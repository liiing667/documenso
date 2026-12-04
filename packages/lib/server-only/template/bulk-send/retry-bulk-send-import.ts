import { prisma } from '@documenso/prisma';
import { TemplateBulkSendImportRowStatus, type Prisma } from '@prisma/client';

import { AppError, AppErrorCode } from '../../../errors/app-error';
import { getTemplateById } from '../get-template-by-id';
import {
  parseBulkSendCsv,
  validateBulkSendCsvRow,
  type TBulkSendCsvRow,
  type TBulkSendCsvStructuralError,
} from '../validate-bulk-send-csv';

export type RetryTemplateBulkSendImportOptions = {
  importId: string;
  userId: number;
  teamId: number;

  /**
   * Optional corrected CSV. When provided, its rows replace the stored data of
   * the failed rows only. A full CSV (same row count as the import) maps by
   * row number; a CSV containing exactly the failed rows maps to them in
   * row-number order.
   */
  csvContent?: string;
};

export type RetryTemplateBulkSendImportResult =
  | {
      ok: true;
      hasPendingRows: boolean;
      retriedRowNumbers: number[];
      templateId: number;
      sendImmediately: boolean;
    }
  | { ok: false; error: TBulkSendCsvStructuralError | { type: 'RETRY_CSV_ROW_COUNT_MISMATCH'; expectedRows: number; actualRows: number } };

const normalizeRowData = (row: TBulkSendCsvRow): Record<string, string> =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value ?? '']));

/**
 * Reset the failed rows of an existing import for processing, optionally
 * applying a corrected CSV to them. Successful rows are never touched, so the
 * same import identity retries only the rows that did not produce a document.
 */
export const retryTemplateBulkSendImport = async ({
  importId,
  userId,
  teamId,
  csvContent,
}: RetryTemplateBulkSendImportOptions): Promise<RetryTemplateBulkSendImportResult> => {
  const importRecord = await prisma.templateBulkSendImport.findFirst({
    where: {
      id: importId,
      userId,
      teamId,
    },
    include: {
      rows: true,
    },
  });

  if (!importRecord) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Bulk send import not found',
    });
  }

  const template = await getTemplateById({
    id: {
      type: 'templateId',
      id: importRecord.templateId,
    },
    userId,
    teamId,
  });

  const failedRows = importRecord.rows
    .filter((row) => row.status === TemplateBulkSendImportRowStatus.FAILED)
    .sort((a, b) => a.rowNumber - b.rowNumber);

  const correctedByRowId = new Map<string, TBulkSendCsvRow>();

  if (csvContent !== undefined) {
    const parsed = parseBulkSendCsv({
      csvContent,
      recipientCount: template.recipients.length,
    });

    if (!parsed.success) {
      return { ok: false, error: parsed.error };
    }

    if (parsed.rows.length === importRecord.totalRows) {
      // Full corrected CSV: align by 1-indexed row number.
      parsed.rows.forEach((csvRow, index) => {
        const rowNumber = index + 1;
        const target = failedRows.find((row) => row.rowNumber === rowNumber);

        if (target) {
          correctedByRowId.set(target.id, csvRow);
        }
      });
    } else if (parsed.rows.length === failedRows.length) {
      // Corrected file containing only the failed rows, in original order.
      parsed.rows.forEach((csvRow, index) => {
        const target = failedRows[index];

        if (target) {
          correctedByRowId.set(target.id, csvRow);
        }
      });
    } else {
      return {
        ok: false,
        error: {
          type: 'RETRY_CSV_ROW_COUNT_MISMATCH',
          expectedRows: importRecord.totalRows,
          actualRows: parsed.rows.length,
        },
      };
    }
  }

  const retriedRowNumbers: number[] = [];

  for (const row of failedRows) {
    const correctedRow = correctedByRowId.get(row.id);
    const rowData = correctedRow ?? (row.data as TBulkSendCsvRow);

    const rowErrors = validateBulkSendCsvRow({
      row: rowData,
      rowNumber: row.rowNumber,
      recipientCount: template.recipients.length,
    });

    const firstError = rowErrors[0] ?? null;

    if (firstError && correctedRow === undefined) {
      // No corrected data was supplied and the stored row is still invalid:
      // keep it failed with the validation reason instead of attempting creation.
      await prisma.templateBulkSendImportRow.update({
        where: {
          id: row.id,
        },
        data: {
          status: TemplateBulkSendImportRowStatus.FAILED,
          column: firstError.column,
          errorMessage: firstError.message,
        },
      });

      continue;
    }

    if (firstError && correctedRow !== undefined) {
      // The corrected CSV still has an invalid value for this row.
      await prisma.templateBulkSendImportRow.update({
        where: {
          id: row.id,
        },
        data: {
          data: normalizeRowData(correctedRow) as Prisma.InputJsonValue,
          status: TemplateBulkSendImportRowStatus.FAILED,
          column: firstError.column,
          errorMessage: firstError.message,
        },
      });

      continue;
    }

    await prisma.templateBulkSendImportRow.update({
      where: {
        id: row.id,
      },
      data: {
          ...(correctedRow
            ? { data: normalizeRowData(correctedRow) as Prisma.InputJsonValue }
            : {}),
        status: TemplateBulkSendImportRowStatus.PENDING,
        column: null,
        errorMessage: null,
      },
    });

    retriedRowNumbers.push(row.rowNumber);
  }

  if (retriedRowNumbers.length > 0) {
    await prisma.templateBulkSendImport.update({
      where: {
        id: importId,
      },
      data: {
        status: 'PROCESSING',
        completedAt: null,
      },
    });
  }

  return {
    ok: true,
    hasPendingRows: retriedRowNumbers.length > 0,
    retriedRowNumbers,
    templateId: importRecord.templateId,
    sendImmediately: importRecord.sendImmediately,
  };
};
