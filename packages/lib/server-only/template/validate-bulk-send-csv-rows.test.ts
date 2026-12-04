import { describe, expect, it } from 'vitest';

import {
  groupBulkSendCsvRowErrors,
  parseBulkSendCsv,
  validateBulkSendCsvRow,
} from './validate-bulk-send-csv';

const buildCsv = (headers: string[], rows: string[][]) =>
  [headers.join(','), ...rows.map((row) => row.join(','))].join('\n');

describe('parseBulkSendCsv', () => {
  it('returns rows and per-row errors instead of rejecting the whole file', () => {
    const csvContent = buildCsv(
      ['recipient_1_email', 'recipient_1_name'],
      [
        ['alice@example.com', 'Alice'],
        ['not-an-email', 'Bad Row'],
        ['carol@example.com', 'Carol'],
      ],
    );

    const result = parseBulkSendCsv({ csvContent, recipientCount: 1 });

    expect(result.success).toBe(true);

    if (!result.success) {
      throw new Error('Expected parse to succeed');
    }

    expect(result.rows).toHaveLength(3);
    expect(result.rowErrors).toEqual([
      expect.objectContaining({ row: 2, column: 'recipient_1_email' }),
    ]);
  });

  it('keeps structural failures as fatal errors', () => {
    const result = parseBulkSendCsv({
      csvContent: buildCsv(['recipient_1_name'], [['Alice']]),
      recipientCount: 1,
    });

    expect(result).toEqual({
      success: false,
      error: { type: 'MISSING_COLUMNS', missingColumns: ['recipient_1_email'] },
    });
  });

  it('groups row errors by 1-indexed row number', () => {
    const csvContent = buildCsv(
      ['recipient_1_email', 'recipient_2_email'],
      [['not-an-email', 'also-bad'], ['bob@example.com', 'carol@example.com']],
    );

    const result = parseBulkSendCsv({ csvContent, recipientCount: 2 });

    if (!result.success) {
      throw new Error('Expected parse to succeed');
    }

    const errorsByRow = groupBulkSendCsvRowErrors(result.rowErrors);

    expect([...errorsByRow.keys()]).toEqual([1]);
    expect(errorsByRow.get(1)).toHaveLength(2);
  });

  it('validates a single row with the supplied row number', () => {
    const errors = validateBulkSendCsvRow({
      row: { recipient_1_email: 'bad' },
      rowNumber: 7,
      recipientCount: 1,
    });

    expect(errors).toEqual([expect.objectContaining({ row: 7, column: 'recipient_1_email' })]);
  });
});
