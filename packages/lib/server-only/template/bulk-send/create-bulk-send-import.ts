import { prisma } from '@documenso/prisma';
import {
  TemplateBulkSendImportRowStatus,
  TemplateBulkSendImportStatus,
  type Prisma,
} from '@prisma/client';

import { getTemplateById } from '../get-template-by-id';
import {
  groupBulkSendCsvRowErrors,
  parseBulkSendCsv,
  type TBulkSendCsvStructuralError,
} from '../validate-bulk-send-csv';

export type CreateTemplateBulkSendImportOptions = {
  userId: number;
  teamId: number;
  templateId: number;
  csvContent: string;
  sendImmediately: boolean;
  maxRows?: number;
};

export type CreateTemplateBulkSendImportResult =
  | { ok: true; importId: string }
  | { ok: false; error: TBulkSendCsvStructuralError };

/**
 * Persist a bulk send upload as an import with one row per CSV line.
 *
 * Structural problems (unreadable CSV, missing columns, row limit) reject the
 * upload before anything is stored. Rows with invalid recipient values are
 * stored as FAILED with their error so the caller can show a per-row result
 * table; valid rows are stored as PENDING for the processing job.
 */
export const createTemplateBulkSendImport = async ({
  userId,
  teamId,
  templateId,
  csvContent,
  sendImmediately,
  maxRows,
}: CreateTemplateBulkSendImportOptions): Promise<CreateTemplateBulkSendImportResult> => {
  const template = await getTemplateById({
    id: {
      type: 'templateId',
      id: templateId,
    },
    userId,
    teamId,
  });

  const parsed = parseBulkSendCsv({
    csvContent,
    recipientCount: template.recipients.length,
    maxRows,
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error };
  }

  const errorsByRow = groupBulkSendCsvRowErrors(parsed.rowErrors);

  const importRecord = await prisma.templateBulkSendImport.create({
    data: {
      userId,
      teamId,
      templateId,
      sendImmediately,
      status: TemplateBulkSendImportStatus.PROCESSING,
      totalRows: parsed.rows.length,
      rows: {
        create: parsed.rows.map((row, index) => {
          const rowNumber = index + 1;
          const rowErrors = errorsByRow.get(rowNumber) ?? [];
          const firstError = rowErrors[0] ?? null;

          // csv-parse can yield undefined for trailing/missing cells; the row
          // data is persisted as plain strings so retries and the UI can read
          // every column without undefined handling.
          const data = Object.fromEntries(
            Object.entries(row).map(([key, value]) => [key, value ?? '']),
          ) as Prisma.InputJsonValue;

          return {
            rowNumber,
            data,
            status: firstError
              ? TemplateBulkSendImportRowStatus.FAILED
              : TemplateBulkSendImportRowStatus.PENDING,
            column: firstError?.column ?? null,
            errorMessage: firstError?.message ?? null,
          };
        }),
      },
    },
    select: {
      id: true,
    },
  });

  return { ok: true, importId: importRecord.id };
};
