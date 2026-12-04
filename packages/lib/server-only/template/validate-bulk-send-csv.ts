import { parse } from 'csv-parse/sync';
import { z } from 'zod';

import { zEmail } from '../../utils/zod';

const ZRecipientRowSchema = z.object({
  name: z.string().optional(),
  email: z.union([
    zEmail('Value must be a valid email or empty string'),
    z.string().max(0, { message: 'Value must be a valid email or empty string' }),
  ]),
});

export type TBulkSendCsvRow = Record<string, string | undefined>;

export type TBulkSendCsvRowError = {
  /**
   * The 1-indexed row number the error occurred on, excluding the header row.
   */
  row: number;

  /**
   * The column the error occurred in, such as `recipient_1_email`.
   */
  column: string;

  message: string;
};

export type TBulkSendCsvStructuralError =
  | { type: 'PARSE_ERROR' }
  | { type: 'EMPTY' }
  | { type: 'ROW_LIMIT_EXCEEDED'; rowCount: number; maxRows: number }
  | { type: 'MISSING_COLUMNS'; missingColumns: string[] };

export type TBulkSendCsvError =
  | TBulkSendCsvStructuralError
  | { type: 'INVALID_RECIPIENTS'; rowErrors: TBulkSendCsvRowError[] };

export type TValidateBulkSendCsvResult =
  | { success: true; data: TBulkSendCsvRow[] }
  | { success: false; error: TBulkSendCsvError };

export type TParseBulkSendCsvResult =
  | { success: true; rows: TBulkSendCsvRow[]; rowErrors: TBulkSendCsvRowError[] }
  | { success: false; error: TBulkSendCsvStructuralError };

export type ValidateBulkSendCsvOptions = {
  csvContent: string;

  /**
   * The number of recipients configured on the template, used to derive the
   * required `recipient_N_email` columns.
   */
  recipientCount: number;

  maxRows?: number;
};

export const BULK_SEND_CSV_MAX_ROWS = 100;

export const getBulkSendEmailColumn = (recipientIndex: number) => `recipient_${recipientIndex + 1}_email`;

export const getBulkSendNameColumn = (recipientIndex: number) => `recipient_${recipientIndex + 1}_name`;

/**
 * Validate every recipient cell of one CSV row and return its row errors with
 * the caller-provided 1-indexed row number.
 */
export const validateBulkSendCsvRow = ({
  row,
  rowNumber,
  recipientCount,
}: {
  row: TBulkSendCsvRow;
  rowNumber: number;
  recipientCount: number;
}): TBulkSendCsvRowError[] => {
  const rowErrors: TBulkSendCsvRowError[] = [];

  for (let recipientIndex = 0; recipientIndex < recipientCount; recipientIndex += 1) {
    const nameKey = getBulkSendNameColumn(recipientIndex);
    const emailKey = getBulkSendEmailColumn(recipientIndex);

    const parsed = ZRecipientRowSchema.safeParse({
      name: row[nameKey],
      email: row[emailKey],
    });

    if (!parsed.success) {
      rowErrors.push({
        row: rowNumber,
        column: emailKey,
        message: parsed.error.issues?.[0]?.message ?? 'Invalid value',
      });
    }
  }

  return rowErrors;
};

/**
 * Parse a bulk send CSV and validate its structure and recipient values.
 *
 * Unlike {@link validateBulkSendCsv}, invalid recipient rows are reported in
 * `rowErrors` instead of rejecting the whole file, so callers can create an
 * import with per-row results and retry only the failed rows.
 */
export const parseBulkSendCsv = ({
  csvContent,
  recipientCount,
  maxRows = BULK_SEND_CSV_MAX_ROWS,
}: ValidateBulkSendCsvOptions): TParseBulkSendCsvResult => {
  let rows: TBulkSendCsvRow[];

  try {
    rows = parse(csvContent, { columns: true, skip_empty_lines: true });
  } catch {
    return { success: false, error: { type: 'PARSE_ERROR' } };
  }

  if (rows.length === 0) {
    return { success: false, error: { type: 'EMPTY' } };
  }

  if (rows.length > maxRows) {
    return { success: false, error: { type: 'ROW_LIMIT_EXCEEDED', rowCount: rows.length, maxRows } };
  }

  const csvHeaders = Object.keys(rows[0] ?? {});

  const requiredHeaders = Array.from({ length: recipientCount }, (_, index) => getBulkSendEmailColumn(index));

  const missingColumns = requiredHeaders.filter((header) => !csvHeaders.includes(header));

  if (missingColumns.length > 0) {
    return { success: false, error: { type: 'MISSING_COLUMNS', missingColumns } };
  }

  const rowErrors: TBulkSendCsvRowError[] = [];

  for (const [rowIndex, row] of rows.entries()) {
    rowErrors.push(...validateBulkSendCsvRow({ row, rowNumber: rowIndex + 1, recipientCount }));
  }

  return { success: true, rows, rowErrors };
};

/**
 * Validate the CSV provided for a template bulk send.
 *
 * Returns a discriminated union so callers can surface structured error
 * details, such as which rows contain invalid recipients.
 */
export const validateBulkSendCsv = (options: ValidateBulkSendCsvOptions): TValidateBulkSendCsvResult => {
  const parsed = parseBulkSendCsv(options);

  if (!parsed.success) {
    return { success: false, error: parsed.error };
  }

  if (parsed.rowErrors.length > 0) {
    return { success: false, error: { type: 'INVALID_RECIPIENTS', rowErrors: parsed.rowErrors } };
  }

  return { success: true, data: parsed.rows };
};

/**
 * Group the row errors produced by {@link parseBulkSendCsv} by 1-indexed row
 * number so an import row can carry its own validation outcome.
 */
export const groupBulkSendCsvRowErrors = (
  rowErrors: TBulkSendCsvRowError[],
): Map<number, TBulkSendCsvRowError[]> => {
  const errorsByRow = new Map<number, TBulkSendCsvRowError[]>();

  for (const rowError of rowErrors) {
    const existing = errorsByRow.get(rowError.row) ?? [];
    existing.push(rowError);
    errorsByRow.set(rowError.row, existing);
  }

  return errorsByRow;
};
