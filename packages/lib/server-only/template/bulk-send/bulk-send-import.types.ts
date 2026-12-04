import type {
  TemplateBulkSendImport,
  TemplateBulkSendImportRow,
  TemplateBulkSendImportRowStatus,
  TemplateBulkSendImportStatus,
} from '@prisma/client';

export type TBulkSendImportRowDto = {
  id: string;
  rowNumber: number;
  status: TemplateBulkSendImportRowStatus;
  column: string | null;
  errorMessage: string | null;
  envelopeId: string | null;
  attempts: number;
  recipientEmail: string;
  recipientName: string;
  data: Record<string, string>;
  createdAt: string;
  processedAt: string | null;
};

export type TBulkSendImportDto = {
  id: string;
  userId: number;
  teamId: number;
  templateId: number;
  sendImmediately: boolean;
  status: TemplateBulkSendImportStatus;
  totalRows: number;
  successCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  rows: TBulkSendImportRowDto[];
};

type TBulkSendImportWithRows = TemplateBulkSendImport & {
  rows: TemplateBulkSendImportRow[];
};

const toIsoString = (value: Date | null): string | null => (value ? value.toISOString() : null);

/**
 * Derive the aggregate import status from the row states. An import with any
 * pending row is still processing; otherwise it is completed when every row
 * succeeded, failed when none did, and partial when both outcomes exist.
 */
export const getBulkSendImportStatus = (
  rows: Pick<TemplateBulkSendImportRow, 'status'>[],
): TemplateBulkSendImportStatus => {
  if (rows.some((row) => row.status === 'PENDING')) {
    return 'PROCESSING';
  }

  const successCount = rows.filter((row) => row.status === 'SUCCESS').length;
  const failedCount = rows.filter((row) => row.status === 'FAILED').length;

  if (failedCount === 0) {
    return 'COMPLETED';
  }

  if (successCount === 0) {
    return 'FAILED';
  }

  return 'PARTIAL';
};

export const serializeBulkSendImport = (
  importRecord: TBulkSendImportWithRows,
): TBulkSendImportDto => {
  const rows = [...importRecord.rows]
    .sort((a, b) => a.rowNumber - b.rowNumber)
    .map((row): TBulkSendImportRowDto => {
      const data = (row.data ?? {}) as Record<string, string>;

      return {
        id: row.id,
        rowNumber: row.rowNumber,
        status: row.status,
        column: row.column,
        errorMessage: row.errorMessage,
        envelopeId: row.envelopeId,
        attempts: row.attempts,
        recipientEmail: data.recipient_1_email ?? '',
        recipientName: data.recipient_1_name ?? '',
        data,
        createdAt: row.createdAt.toISOString(),
        processedAt: toIsoString(row.processedAt),
      };
    });

  return {
    id: importRecord.id,
    userId: importRecord.userId,
    teamId: importRecord.teamId,
    templateId: importRecord.templateId,
    sendImmediately: importRecord.sendImmediately,
    status: importRecord.status,
    totalRows: importRecord.totalRows,
    successCount: importRecord.successCount,
    failedCount: importRecord.failedCount,
    createdAt: importRecord.createdAt.toISOString(),
    updatedAt: importRecord.updatedAt.toISOString(),
    completedAt: toIsoString(importRecord.completedAt),
    rows,
  };
};
