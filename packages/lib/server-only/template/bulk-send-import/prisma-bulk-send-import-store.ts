import { prisma } from '@documenso/prisma';
import {
  Prisma,
  TemplateBulkSendImportRowStatus,
  TemplateBulkSendImportStatus,
} from '@prisma/client';

import type { TBulkSendCsvRow, TBulkSendCsvRowError } from '../validate-bulk-send-csv';
import type {
  BulkSendImportStore,
  TBulkSendImport,
  TBulkSendImportRow,
  TBulkSendImportRowStatus,
  TBulkSendImportStatus,
} from './bulk-send-import.types';

const ROW_STATUS_MAP: Record<TBulkSendImportRowStatus, TemplateBulkSendImportRowStatus> = {
  PENDING: TemplateBulkSendImportRowStatus.PENDING,
  PROCESSING: TemplateBulkSendImportRowStatus.PROCESSING,
  SUCCESS: TemplateBulkSendImportRowStatus.SUCCESS,
  FAILED: TemplateBulkSendImportRowStatus.FAILED,
};

const mapRow = (row: import('@prisma/client').TemplateBulkSendImportRow): TBulkSendImportRow => {
  return {
    id: row.id,
    importId: row.importId,
    rowNumber: row.rowNumber,
    status: row.status as TBulkSendImportRowStatus,
    rowData: row.rowData as TBulkSendCsvRow,
    errors: row.errors as TBulkSendCsvRowError[],
    errorMessage: row.errorMessage,
    envelopeId: row.envelopeId,
    attempts: row.attempts,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const mapImport = (
  bulkImport: import('@prisma/client').TemplateBulkSendImport & {
    rows: import('@prisma/client').TemplateBulkSendImportRow[];
  },
): TBulkSendImport => {
  return {
    id: bulkImport.id,
    templateId: bulkImport.templateId,
    teamId: bulkImport.teamId,
    userId: bulkImport.userId,
    status: bulkImport.status as TBulkSendImportStatus,
    sendImmediately: bulkImport.sendImmediately,
    totalRows: bulkImport.totalRows,
    successCount: bulkImport.successCount,
    failedCount: bulkImport.failedCount,
    rows: bulkImport.rows.map(mapRow),
    createdAt: bulkImport.createdAt,
    updatedAt: bulkImport.updatedAt,
  };
};

export class PrismaBulkSendImportStore implements BulkSendImportStore {
  public async createImport(
    input: Parameters<BulkSendImportStore['createImport']>[0],
  ): Promise<TBulkSendImport> {
    const failedCount = input.rows.filter((row) => row.errors.length > 0).length;

    const bulkImport = await prisma.templateBulkSendImport.create({
      data: {
        id: input.id,
        templateId: input.templateId,
        teamId: input.teamId,
        userId: input.userId,
        sendImmediately: input.sendImmediately,
        totalRows: input.rows.length,
        failedCount,
        rows: {
          create: input.rows.map((row) => {
            return {
              id: `${input.id}-row-${row.rowNumber}`,
              rowNumber: row.rowNumber,
              status:
                row.errors.length > 0
                  ? TemplateBulkSendImportRowStatus.FAILED
                  : TemplateBulkSendImportRowStatus.PENDING,
              rowData: row.rowData as Prisma.InputJsonValue,
              errors: row.errors as Prisma.InputJsonValue,
              errorMessage:
                row.errors.length > 0 ? (row.errors[0]?.message ?? 'Invalid row') : null,
            };
          }),
        },
      },
      include: {
        rows: true,
      },
    });

    return mapImport(bulkImport);
  }

  public async getImportById(input: { id: string }): Promise<TBulkSendImport | null> {
    const bulkImport = await prisma.templateBulkSendImport.findUnique({
      where: {
        id: input.id,
      },
      include: {
        rows: {
          orderBy: {
            rowNumber: 'asc',
          },
        },
      },
    });

    return bulkImport ? mapImport(bulkImport) : null;
  }

  public async updateRow(
    input: Parameters<BulkSendImportStore['updateRow']>[0],
  ): Promise<TBulkSendImportRow> {
    const row = await prisma.templateBulkSendImportRow.update({
      where: {
        id: input.rowId,
      },
      data: {
        status: ROW_STATUS_MAP[input.status],
        errorMessage: input.errorMessage,
        envelopeId: input.envelopeId,
        attempts: input.incrementAttempts ? { increment: 1 } : undefined,
      },
    });

    return mapRow(row);
  }

  public async recomputeImportCounts(input: { importId: string }): Promise<TBulkSendImport> {
    const rows = await prisma.templateBulkSendImportRow.findMany({
      where: {
        importId: input.importId,
      },
    });

    const successCount = rows.filter(
      (row) => row.status === TemplateBulkSendImportRowStatus.SUCCESS,
    ).length;
    const failedCount = rows.filter(
      (row) => row.status === TemplateBulkSendImportRowStatus.FAILED,
    ).length;
    const hasPending = rows.some(
      (row) =>
        row.status === TemplateBulkSendImportRowStatus.PENDING ||
        row.status === TemplateBulkSendImportRowStatus.PROCESSING,
    );

    const status = hasPending
      ? TemplateBulkSendImportStatus.PROCESSING
      : failedCount > 0
        ? TemplateBulkSendImportStatus.PROCESSING
        : TemplateBulkSendImportStatus.COMPLETED;

    const bulkImport = await prisma.templateBulkSendImport.update({
      where: {
        id: input.importId,
      },
      data: {
        successCount,
        failedCount,
        status,
      },
      include: {
        rows: {
          orderBy: {
            rowNumber: 'asc',
          },
        },
      },
    });

    return mapImport(bulkImport);
  }

  public async replaceFailedRows(
    input: Parameters<BulkSendImportStore['replaceFailedRows']>[0],
  ): Promise<TBulkSendImport> {
    const existingFailedRows = await prisma.templateBulkSendImportRow.findMany({
      where: {
        importId: input.importId,
        status: TemplateBulkSendImportRowStatus.FAILED,
      },
      orderBy: {
        rowNumber: 'asc',
      },
    });

    await prisma.$transaction(
      existingFailedRows.map((existingRow) => {
        const replacement = input.rows.find((row) => row.rowNumber === existingRow.rowNumber);

        if (!replacement) {
          throw new Error(`Missing corrected data for failed row ${existingRow.rowNumber}`);
        }

        return prisma.templateBulkSendImportRow.update({
          where: {
            id: existingRow.id,
          },
          data: {
            rowData: replacement.rowData as Prisma.InputJsonValue,
            errors: replacement.errors as Prisma.InputJsonValue,
            // Keep the row retryable (FAILED) after correction; the explicit
            // retry row selection is what moves it through PROCESSING.
            status: TemplateBulkSendImportRowStatus.FAILED,
            errorMessage:
              replacement.errors.length > 0
                ? (replacement.errors[0]?.message ?? 'Invalid row')
                : null,
          },
        });
      }),
    );

    return this.recomputeImportCounts({ importId: input.importId });
  }
}
