import { nanoid } from 'nanoid';

import { validateBulkSendCsvRows } from '../validate-bulk-send-csv';
import {
  BULK_SEND_IMPORT_ROW_STATUS,
  BULK_SEND_IMPORT_STATUS,
  type BulkSendImportStore,
  type TBulkSendImport,
  type TBulkSendImportRow,
  type TBulkSendImportRowProcessingResult,
} from './bulk-send-import.types';

export type TCreateBulkSendImportFromCsvInput = {
  store: BulkSendImportStore;
  csvContent: string;
  recipientCount: number;
  templateId: number;
  teamId: number;
  userId: number;
  sendImmediately: boolean;
  maxRows?: number;
};

export type TCreateBulkSendImportFromCsvResult =
  | { success: true; import: TBulkSendImport }
  | {
      success: false;
      error: Exclude<
        Awaited<ReturnType<typeof validateBulkSendCsvRows>>,
        { success: true }
      >['error'];
    };

/**
 * Validate a bulk send CSV and persist every data row against a new import
 * identity. Valid rows start as PENDING and invalid rows start as FAILED with
 * their validation errors, so a single upload always yields per-row results
 * instead of an all-or-nothing rejection.
 */
export const createBulkSendImportFromCsv = async ({
  store,
  csvContent,
  recipientCount,
  templateId,
  teamId,
  userId,
  sendImmediately,
  maxRows,
}: TCreateBulkSendImportFromCsvInput): Promise<TCreateBulkSendImportFromCsvResult> => {
  const validationResult = validateBulkSendCsvRows({
    csvContent,
    recipientCount,
    maxRows,
  });

  if (!validationResult.success) {
    return { success: false, error: validationResult.error };
  }

  const bulkImport = await store.createImport({
    id: nanoid(),
    templateId,
    teamId,
    userId,
    sendImmediately,
    rows: validationResult.rowResults.map((rowResult) => {
      return {
        rowNumber: rowResult.row,
        rowData: rowResult.data,
        errors: rowResult.errors,
      };
    }),
  });

  return { success: true, import: bulkImport };
};

export const getBulkSendImport = async ({
  store,
  importId,
  userId,
  teamId,
}: {
  store: BulkSendImportStore;
  importId: string;
  userId: number;
  teamId: number;
}): Promise<TBulkSendImport> => {
  const bulkImport = await store.getImportById({ id: importId });

  if (!bulkImport || bulkImport.userId !== userId || bulkImport.teamId !== teamId) {
    throw new Error('Bulk send import not found');
  }

  return bulkImport;
};

/**
 * Rows eligible for (re)processing within an import.
 *
 * SUCCESS rows are intentionally excluded so retrying after fixing a bad row
 * never creates a second document for the rows that already succeeded.
 */
export const getRetryableRows = (bulkImport: TBulkSendImport): TBulkSendImportRow[] => {
  return bulkImport.rows
    .filter((row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.FAILED)
    .sort((rowA, rowB) => rowA.rowNumber - rowB.rowNumber);
};

export type TApplyCorrectedCsvInput = {
  store: BulkSendImportStore;
  bulkImport: TBulkSendImport;
  csvContent: string;
  recipientCount: number;
  maxRows?: number;
};

export type TApplyCorrectedCsvResult =
  | { success: true; import: TBulkSendImport }
  | {
      success: false;
      error: Exclude<
        Awaited<ReturnType<typeof validateBulkSendCsvRows>>,
        { success: true }
      >['error'];
    };

/**
 * Apply a corrected CSV to the failed rows of an existing import.
 *
 * The corrected CSV must contain one row per currently failed row, in the
 * same order. Successful rows are never touched, so retrying afterwards can
 * only create documents for the corrected rows. Rows that remain invalid stay
 * FAILED with their fresh validation errors.
 */
export const applyCorrectedCsvToFailedRows = async ({
  store,
  bulkImport,
  csvContent,
  recipientCount,
  maxRows,
}: TApplyCorrectedCsvInput): Promise<TApplyCorrectedCsvResult> => {
  const failedRows = getRetryableRows(bulkImport);

  if (failedRows.length === 0) {
    return { success: true, import: bulkImport };
  }

  const validationResult = validateBulkSendCsvRows({
    csvContent,
    recipientCount,
    maxRows,
  });

  if (!validationResult.success) {
    return { success: false, error: validationResult.error };
  }

  if (validationResult.rowResults.length !== failedRows.length) {
    return {
      success: false,
      error: {
        type: 'INVALID_RECIPIENTS',
        rowErrors: [
          {
            row: 0,
            column: 'csv',
            message: `Corrected CSV must contain exactly ${failedRows.length} row(s), one for each failed row`,
          },
        ],
      },
    };
  }

  const updatedImport = await store.replaceFailedRows({
    importId: bulkImport.id,
    rows: failedRows.map((failedRow, index) => {
      const correctedRow = validationResult.rowResults[index];

      return {
        rowNumber: failedRow.rowNumber,
        rowData: correctedRow.data,
        errors: correctedRow.errors,
      };
    }),
  });

  return { success: true, import: updatedImport };
};

export type TProcessBulkSendImportRowsInput = {
  store: BulkSendImportStore;
  bulkImport: TBulkSendImport;
  /**
   * When provided, only these row IDs are processed (a retry). When omitted,
   * every PENDING/FAILED row without a document is processed (initial run).
   */
  rowIds?: string[];
  processRow: (row: TBulkSendImportRow) => Promise<{ envelopeId: string }>;
};

/**
 * Drive the per-row state machine for a bulk send import.
 *
 * Each processed row transitions to PROCESSING, then SUCCESS (with the
 * created envelope id) or FAILED (with the error message). Rows that already
 * carry an envelope id are skipped defensively.
 */
export const processBulkSendImportRows = async ({
  store,
  bulkImport,
  rowIds,
  processRow,
}: TProcessBulkSendImportRowsInput): Promise<TBulkSendImportRowProcessingResult[]> => {
  const selectedRowIds = rowIds ? new Set(rowIds) : null;

  const rowsToProcess = bulkImport.rows.filter((row) => {
    if (row.envelopeId) {
      return false;
    }

    if (selectedRowIds && !selectedRowIds.has(row.id)) {
      return false;
    }

    // On the initial run (no explicit row selection) only rows that passed
    // validation and are still PENDING are processed; validation-failed rows
    // wait for a corrected CSV or an explicit retry with row selection.
    if (!selectedRowIds) {
      return row.status === BULK_SEND_IMPORT_ROW_STATUS.PENDING;
    }

    // Explicit retry: only currently FAILED rows are eligible. PENDING rows
    // belong to the ongoing initial run and SUCCESS rows must never re-run.
    return row.status === BULK_SEND_IMPORT_ROW_STATUS.FAILED;
  });

  const processed: TBulkSendImportRowProcessingResult[] = [];

  for (const row of rowsToProcess) {
    await store.updateRow({
      importId: bulkImport.id,
      rowId: row.id,
      status: BULK_SEND_IMPORT_ROW_STATUS.PROCESSING,
      incrementAttempts: true,
    });

    try {
      const { envelopeId } = await processRow(row);

      const updatedRow = await store.updateRow({
        importId: bulkImport.id,
        rowId: row.id,
        status: BULK_SEND_IMPORT_ROW_STATUS.SUCCESS,
        envelopeId,
        errorMessage: null,
      });

      processed.push({ row: updatedRow, envelopeId });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      await store.updateRow({
        importId: bulkImport.id,
        rowId: row.id,
        status: BULK_SEND_IMPORT_ROW_STATUS.FAILED,
        errorMessage,
      });
    }
  }

  await store.recomputeImportCounts({ importId: bulkImport.id });

  return processed;
};

export { BULK_SEND_IMPORT_ROW_STATUS, BULK_SEND_IMPORT_STATUS };
