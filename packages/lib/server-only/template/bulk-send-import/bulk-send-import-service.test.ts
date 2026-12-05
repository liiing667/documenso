import { describe, expect, it } from 'vitest';
import { BULK_SEND_IMPORT_ROW_STATUS } from './bulk-send-import.types';
import {
  applyCorrectedCsvToFailedRows,
  createBulkSendImportFromCsv,
  getRetryableRows,
  processBulkSendImportRows,
} from './bulk-send-import-service';
import { InMemoryBulkSendImportStore } from './in-memory-bulk-send-import-store';

const buildCsv = (rows: string[][]) =>
  ['recipient_1_email,recipient_1_name', ...rows.map((row) => row.join(','))].join('\n');

const baseInput = {
  recipientCount: 1,
  templateId: 1,
  teamId: 2,
  userId: 3,
  sendImmediately: false,
};

describe('createBulkSendImportFromCsv', () => {
  it('persists valid rows as pending and invalid rows as failed in one import', async () => {
    const store = new InMemoryBulkSendImportStore();

    const result = await createBulkSendImportFromCsv({
      ...baseInput,
      store,
      csvContent: buildCsv([
        ['alice@example.com', 'Alice'],
        ['not-an-email', 'Bob'],
        ['carol@example.com', 'Carol'],
      ]),
    });

    expect(result.success).toBe(true);

    if (!result.success) {
      return;
    }

    expect(result.import.totalRows).toBe(3);
    expect(result.import.successCount).toBe(0);
    expect(result.import.failedCount).toBe(1);
    expect(result.import.rows.map((row) => row.status)).toEqual([
      BULK_SEND_IMPORT_ROW_STATUS.PENDING,
      BULK_SEND_IMPORT_ROW_STATUS.FAILED,
      BULK_SEND_IMPORT_ROW_STATUS.PENDING,
    ]);
    expect(result.import.rows[1]?.errors[0]?.column).toBe('recipient_1_email');
  });

  it('rejects file-level errors without creating an import', async () => {
    const store = new InMemoryBulkSendImportStore();

    const result = await createBulkSendImportFromCsv({
      ...baseInput,
      store,
      csvContent: '',
    });

    expect(result.success).toBe(false);

    if (result.success) {
      return;
    }

    expect(result.error).toEqual({ type: 'EMPTY' });
  });
});

describe('processBulkSendImportRows', () => {
  it('processes pending rows, records envelope ids and skips failed validation rows', async () => {
    const store = new InMemoryBulkSendImportStore();

    const created = await createBulkSendImportFromCsv({
      ...baseInput,
      store,
      csvContent: buildCsv([
        ['alice@example.com', 'Alice'],
        ['not-an-email', 'Bob'],
      ]),
    });

    if (!created.success) {
      throw new Error('expected import creation to succeed');
    }

    const createdEnvelopeIds: string[] = [];

    const processed = await processBulkSendImportRows({
      store,
      bulkImport: created.import,
      processRow: async (row) => {
        const envelopeId = `envelope_${row.rowNumber}`;
        createdEnvelopeIds.push(envelopeId);

        return { envelopeId };
      },
    });

    expect(processed).toHaveLength(1);
    expect(createdEnvelopeIds).toEqual(['envelope_1']);

    const refreshed = await store.getImportById({ id: created.import.id });

    expect(refreshed?.rows.map((row) => row.status)).toEqual([
      BULK_SEND_IMPORT_ROW_STATUS.SUCCESS,
      BULK_SEND_IMPORT_ROW_STATUS.FAILED,
    ]);
    expect(refreshed?.rows[0]?.envelopeId).toBe('envelope_1');
    expect(refreshed?.rows[0]?.attempts).toBe(1);
  });

  it('retries only failed rows and never duplicates successful rows', async () => {
    const store = new InMemoryBulkSendImportStore();

    const created = await createBulkSendImportFromCsv({
      ...baseInput,
      store,
      csvContent: buildCsv([
        ['alice@example.com', 'Alice'],
        ['not-an-email', 'Bob'],
        ['carol@example.com', 'Carol'],
      ]),
    });

    if (!created.success) {
      throw new Error('expected import creation to succeed');
    }

    let envelopeSequence = 0;

    const processRow = async () => {
      envelopeSequence += 1;

      return { envelopeId: `envelope_${envelopeSequence}` };
    };

    await processBulkSendImportRows({
      store,
      bulkImport: created.import,
      processRow,
    });

    // The user fixes the bad row and applies a corrected CSV under the same
    // import identity.
    const corrected = await applyCorrectedCsvToFailedRows({
      store,
      bulkImport: created.import,
      recipientCount: 1,
      csvContent: buildCsv([['bob-fixed@example.com', 'Bob Fixed']]),
    });

    if (!corrected.success) {
      throw new Error('expected corrected CSV to be accepted');
    }

    const retryableRows = getRetryableRows(corrected.import);

    expect(retryableRows).toHaveLength(1);
    expect(retryableRows[0]?.rowNumber).toBe(2);

    const retried = await processBulkSendImportRows({
      store,
      bulkImport: corrected.import,
      rowIds: retryableRows.map((row) => row.id),
      processRow,
    });

    expect(retried).toHaveLength(1);
    expect(retried[0]?.row.rowNumber).toBe(2);

    const finalImport = await store.getImportById({ id: created.import.id });

    expect(finalImport?.successCount).toBe(3);
    expect(finalImport?.failedCount).toBe(0);
    expect(
      finalImport?.rows.every((row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.SUCCESS),
    ).toBe(true);

    // Row 1 and 3 were created once and never retried; row 2 was retried once.
    expect(finalImport?.rows.map((row) => row.attempts)).toEqual([1, 1, 1]);
    expect(envelopeSequence).toBe(3);
  });

  it('keeps a corrected row failed when the replacement is still invalid', async () => {
    const store = new InMemoryBulkSendImportStore();

    const created = await createBulkSendImportFromCsv({
      ...baseInput,
      store,
      csvContent: buildCsv([['not-an-email', 'Bob']]),
    });

    if (!created.success) {
      throw new Error('expected import creation to succeed');
    }

    const corrected = await applyCorrectedCsvToFailedRows({
      store,
      bulkImport: created.import,
      recipientCount: 1,
      csvContent: buildCsv([['still-not-an-email', 'Bob']]),
    });

    if (!corrected.success) {
      throw new Error('expected corrected CSV structure to be accepted');
    }

    expect(corrected.import.rows[0]?.status).toBe(BULK_SEND_IMPORT_ROW_STATUS.FAILED);
    expect(getRetryableRows(corrected.import)).toHaveLength(1);
  });

  it('rejects a corrected CSV whose row count does not match the failed rows', async () => {
    const store = new InMemoryBulkSendImportStore();

    const created = await createBulkSendImportFromCsv({
      ...baseInput,
      store,
      csvContent: buildCsv([
        ['alice@example.com', 'Alice'],
        ['not-an-email', 'Bob'],
      ]),
    });

    if (!created.success) {
      throw new Error('expected import creation to succeed');
    }

    const corrected = await applyCorrectedCsvToFailedRows({
      store,
      bulkImport: created.import,
      recipientCount: 1,
      // Two rows supplied but only one row failed.
      csvContent: buildCsv([
        ['bob@example.com', 'Bob'],
        ['extra@example.com', 'Extra'],
      ]),
    });

    expect(corrected.success).toBe(false);
  });
});
