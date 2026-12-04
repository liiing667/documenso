import { sendDocument } from '@documenso/lib/server-only/document/send-document';
import { createDocumentFromTemplate } from '@documenso/lib/server-only/template/create-document-from-template';
import { getTemplateById } from '@documenso/lib/server-only/template/get-template-by-id';
import { prisma } from '@documenso/prisma';
import {
  TemplateBulkSendImportRowStatus,
  TemplateBulkSendImportStatus,
} from '@prisma/client';

import { AppError } from '../../../errors/app-error';
import type { ApiRequestMetadata } from '../../../universal/extract-request-metadata';
import { getBulkSendImportStatus } from './bulk-send-import.types';
import { resolveBulkSendRowRecipients } from './resolve-row-recipients';

export type ProcessTemplateBulkSendImportOptions = {
  importId: string;
  requestMetadata?: ApiRequestMetadata['requestMetadata'];

  /**
   * When set, only these 1-indexed CSV row numbers are processed. Retry jobs
   * pass the reset failed rows so they can never touch rows the initial run
   * already owns or succeeded on.
   */
  onlyRowNumbers?: number[];
};

export type ProcessTemplateBulkSendImportSummary = {
  total: number;
  success: number;
  failed: number;
  errors: string[];
};

const buildRequestMetadata = (requestMetadata?: ApiRequestMetadata['requestMetadata']): ApiRequestMetadata => ({
  source: 'app',
  auth: 'session',
  requestMetadata: requestMetadata ?? {},
});

const getErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : 'Unknown error');

/**
 * Process the pending rows of a bulk send import.
 *
 * Row state is the idempotency boundary: SUCCESS rows (and rows that already
 * have an envelopeId) are never created again, so retrying a failed row through
 * the same import cannot duplicate the documents created by earlier rows.
 */
export const processTemplateBulkSendImport = async ({
  importId,
  requestMetadata,
  onlyRowNumbers,
}: ProcessTemplateBulkSendImportOptions): Promise<ProcessTemplateBulkSendImportSummary> => {
  const importRecord = await prisma.templateBulkSendImport.findUniqueOrThrow({
    where: {
      id: importId,
    },
    include: {
      rows: true,
    },
  });

  const template = await getTemplateById({
    id: {
      type: 'templateId',
      id: importRecord.templateId,
    },
    userId: importRecord.userId,
    teamId: importRecord.teamId,
  });

  const rows = [...importRecord.rows].sort((a, b) => a.rowNumber - b.rowNumber);
  const metadata = buildRequestMetadata(requestMetadata);
  const targetRowNumbers = onlyRowNumbers ? new Set(onlyRowNumbers) : null;

  const processableRows = rows.filter(
    (row) =>
      row.status === TemplateBulkSendImportRowStatus.PENDING &&
      (targetRowNumbers === null || targetRowNumbers.has(row.rowNumber)),
  );

  for (const row of processableRows) {
    try {
      let envelopeId = row.envelopeId;

      if (!envelopeId) {
        const envelope = await createDocumentFromTemplate({
          id: {
            type: 'templateId',
            id: template.id,
          },
          userId: importRecord.userId,
          teamId: importRecord.teamId,
          recipients: resolveBulkSendRowRecipients(row.data as Record<string, string>, template.recipients),
          requestMetadata: metadata,
        });

        envelopeId = envelope.id;

        // Persist the created envelope before anything else so an interrupted
        // run or a retry resumes the row instead of creating a duplicate draft.
        await prisma.templateBulkSendImportRow.update({
          where: {
            id: row.id,
          },
          data: {
            envelopeId,
          },
        });
      }

      if (importRecord.sendImmediately) {
        await sendDocument({
          id: {
            type: 'envelopeId',
            id: envelopeId,
          },
          userId: importRecord.userId,
          teamId: importRecord.teamId,
          requestMetadata: metadata,
        }).catch((error) => {
          console.error(error);

          throw new AppError('DOCUMENT_SEND_FAILED');
        });
      }

      await prisma.templateBulkSendImportRow.update({
        where: {
          id: row.id,
        },
        data: {
          status: TemplateBulkSendImportRowStatus.SUCCESS,
          errorMessage: null,
          column: null,
          processedAt: new Date(),
          attempts: {
            increment: 1,
          },
        },
      });
    } catch (error) {
      const errorMessage = getErrorMessage(error);

      await prisma.templateBulkSendImportRow.update({
        where: {
          id: row.id,
        },
        data: {
          status: TemplateBulkSendImportRowStatus.FAILED,
          errorMessage,
          processedAt: new Date(),
          attempts: {
            increment: 1,
          },
        },
      });
    }
  }

  const refreshedRows = await prisma.templateBulkSendImportRow.findMany({
    where: {
      importId,
    },
    orderBy: {
      rowNumber: 'asc',
    },
  });

  const status = getBulkSendImportStatus(refreshedRows);
  const finalSuccessCount = refreshedRows.filter(
    (row) => row.status === TemplateBulkSendImportRowStatus.SUCCESS,
  ).length;
  const finalFailedCount = refreshedRows.filter(
    (row) => row.status === TemplateBulkSendImportRowStatus.FAILED,
  ).length;
  const errors = refreshedRows
    .filter((row) => row.status === TemplateBulkSendImportRowStatus.FAILED)
    .map((row) => `Row ${row.rowNumber}: Was unable to be processed - ${row.errorMessage ?? 'Unknown error'}`);

  await prisma.templateBulkSendImport.update({
    where: {
      id: importId,
    },
    data: {
      status,
      successCount: finalSuccessCount,
      failedCount: finalFailedCount,
      completedAt: status === TemplateBulkSendImportStatus.PROCESSING ? null : new Date(),
    },
  });

  return {
    total: rows.length,
    success: finalSuccessCount,
    failed: finalFailedCount,
    errors,
  };
};
