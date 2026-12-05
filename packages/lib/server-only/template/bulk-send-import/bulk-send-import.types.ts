import type { TBulkSendCsvRow, TBulkSendCsvRowError } from '../validate-bulk-send-csv';

export const BULK_SEND_IMPORT_ROW_STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
} as const;

export type TBulkSendImportRowStatus =
  (typeof BULK_SEND_IMPORT_ROW_STATUS)[keyof typeof BULK_SEND_IMPORT_ROW_STATUS];

export const BULK_SEND_IMPORT_STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
} as const;

export type TBulkSendImportStatus =
  (typeof BULK_SEND_IMPORT_STATUS)[keyof typeof BULK_SEND_IMPORT_STATUS];

export type TBulkSendImportRow = {
  id: string;
  importId: string;
  rowNumber: number;
  status: TBulkSendImportRowStatus;
  rowData: TBulkSendCsvRow;
  errors: TBulkSendCsvRowError[];
  errorMessage: string | null;
  envelopeId: string | null;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
};

export type TBulkSendImport = {
  id: string;
  templateId: number;
  teamId: number;
  userId: number;
  status: TBulkSendImportStatus;
  sendImmediately: boolean;
  totalRows: number;
  successCount: number;
  failedCount: number;
  rows: TBulkSendImportRow[];
  createdAt: Date;
  updatedAt: Date;
};

export type TCreateBulkSendImportRowInput = {
  rowNumber: number;
  rowData: TBulkSendCsvRow;
  errors: TBulkSendCsvRowError[];
};

/**
 * Persistence boundary for bulk send imports.
 *
 * The production implementation is backed by Prisma. Keeping the domain
 * services dependent on this port instead of the client directly means the
 * upload/retry state machine can be exercised against an in-memory store in
 * environments where a database is unavailable.
 */
export type BulkSendImportStore = {
  createImport(input: {
    id: string;
    templateId: number;
    teamId: number;
    userId: number;
    sendImmediately: boolean;
    rows: TCreateBulkSendImportRowInput[];
  }): Promise<TBulkSendImport>;

  getImportById(input: { id: string }): Promise<TBulkSendImport | null>;

  updateRow(input: {
    importId: string;
    rowId: string;
    status: TBulkSendImportRowStatus;
    errorMessage?: string | null;
    envelopeId?: string | null;
    incrementAttempts?: boolean;
  }): Promise<TBulkSendImportRow>;

  replaceFailedRows(input: {
    importId: string;
    rows: TCreateBulkSendImportRowInput[];
  }): Promise<TBulkSendImport>;

  recomputeImportCounts(input: { importId: string }): Promise<TBulkSendImport>;
};

export type TBulkSendImportRowProcessingResult = {
  row: TBulkSendImportRow;
  envelopeId: string;
};
