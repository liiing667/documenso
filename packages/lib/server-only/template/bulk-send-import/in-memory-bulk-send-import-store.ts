import {
  BULK_SEND_IMPORT_ROW_STATUS,
  BULK_SEND_IMPORT_STATUS,
  type BulkSendImportStore,
  type TBulkSendImport,
  type TBulkSendImportRow,
} from './bulk-send-import.types';

/**
 * In-memory BulkSendImportStore.
 *
 * Mirrors the Prisma-backed store semantics without any I/O so the bulk send
 * state machine can be exercised end to end in tests and local scripts where
 * a database is not available. Not safe for concurrent access.
 */
export class InMemoryBulkSendImportStore implements BulkSendImportStore {
  private readonly _imports = new Map<string, TBulkSendImport>();

  public async createImport(
    input: Parameters<BulkSendImportStore['createImport']>[0],
  ): Promise<TBulkSendImport> {
    const now = new Date();

    const rows: TBulkSendImportRow[] = input.rows.map((row, index) => {
      return {
        id: `${input.id}-row-${index + 1}`,
        importId: input.id,
        rowNumber: row.rowNumber,
        status:
          row.errors.length > 0
            ? BULK_SEND_IMPORT_ROW_STATUS.FAILED
            : BULK_SEND_IMPORT_ROW_STATUS.PENDING,
        rowData: row.rowData,
        errors: row.errors,
        errorMessage: row.errors.length > 0 ? (row.errors[0]?.message ?? 'Invalid row') : null,
        envelopeId: null,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
    });

    const bulkImport: TBulkSendImport = {
      id: input.id,
      templateId: input.templateId,
      teamId: input.teamId,
      userId: input.userId,
      status: BULK_SEND_IMPORT_STATUS.PENDING,
      sendImmediately: input.sendImmediately,
      totalRows: rows.length,
      successCount: rows.filter((row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.SUCCESS).length,
      failedCount: rows.filter((row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.FAILED).length,
      rows,
      createdAt: now,
      updatedAt: now,
    };

    this._imports.set(bulkImport.id, bulkImport);

    return this._clone(bulkImport);
  }

  public async getImportById(input: { id: string }): Promise<TBulkSendImport | null> {
    const bulkImport = this._imports.get(input.id);

    return bulkImport ? this._clone(bulkImport) : null;
  }

  public async updateRow(
    input: Parameters<BulkSendImportStore['updateRow']>[0],
  ): Promise<TBulkSendImportRow> {
    const bulkImport = this._imports.get(input.importId);

    if (!bulkImport) {
      throw new Error(`Bulk send import ${input.importId} not found`);
    }

    const row = bulkImport.rows.find((candidate) => candidate.id === input.rowId);

    if (!row) {
      throw new Error(`Bulk send import row ${input.rowId} not found`);
    }

    row.status = input.status;
    row.updatedAt = new Date();

    if (input.incrementAttempts) {
      row.attempts += 1;
    }

    if (input.errorMessage !== undefined) {
      row.errorMessage = input.errorMessage ?? null;
    }

    if (input.envelopeId !== undefined) {
      row.envelopeId = input.envelopeId ?? null;
    }

    return this._cloneRow(row);
  }

  public async recomputeImportCounts(input: { importId: string }): Promise<TBulkSendImport> {
    const bulkImport = this._imports.get(input.importId);

    if (!bulkImport) {
      throw new Error(`Bulk send import ${input.importId} not found`);
    }

    bulkImport.successCount = bulkImport.rows.filter(
      (row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.SUCCESS,
    ).length;
    bulkImport.failedCount = bulkImport.rows.filter(
      (row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.FAILED,
    ).length;
    bulkImport.status =
      bulkImport.failedCount === 0
        ? BULK_SEND_IMPORT_STATUS.COMPLETED
        : BULK_SEND_IMPORT_STATUS.PROCESSING;
    bulkImport.updatedAt = new Date();

    return this._clone(bulkImport);
  }

  public async replaceFailedRows(
    input: Parameters<BulkSendImportStore['replaceFailedRows']>[0],
  ): Promise<TBulkSendImport> {
    const bulkImport = this._imports.get(input.importId);

    if (!bulkImport) {
      throw new Error(`Bulk send import ${input.importId} not found`);
    }

    const replacementsByRowNumber = new Map(input.rows.map((row) => [row.rowNumber, row]));

    bulkImport.rows = bulkImport.rows.map((row) => {
      const replacement = replacementsByRowNumber.get(row.rowNumber);

      if (!replacement || row.status !== BULK_SEND_IMPORT_ROW_STATUS.FAILED) {
        return row;
      }

      const now = new Date();

      return {
        ...row,
        rowData: replacement.rowData,
        errors: replacement.errors,
        // Corrected rows remain FAILED until the explicit retry enqueues
        // them: a corrected row with no validation errors simply has its
        // error message cleared while staying retryable.
        status: BULK_SEND_IMPORT_ROW_STATUS.FAILED,
        errorMessage:
          replacement.errors.length > 0 ? (replacement.errors[0]?.message ?? 'Invalid row') : null,
        updatedAt: now,
      };
    });

    return this.recomputeImportCounts({ importId: bulkImport.id });
  }

  private _clone(bulkImport: TBulkSendImport): TBulkSendImport {
    return {
      ...bulkImport,
      rows: bulkImport.rows.map((row) => this._cloneRow(row)),
    };
  }

  private _cloneRow(row: TBulkSendImportRow): TBulkSendImportRow {
    return {
      ...row,
      rowData: { ...row.rowData },
      errors: row.errors.map((error) => ({ ...error })),
    };
  }
}
