import { BulkSendCompleteEmail } from '@documenso/email/templates/bulk-send-complete';
import { sendDocument } from '@documenso/lib/server-only/document/send-document';
import type { TBulkSendImportRow } from '@documenso/lib/server-only/template/bulk-send-import/bulk-send-import.types';
import {
  BULK_SEND_IMPORT_ROW_STATUS,
  getBulkSendImport,
  processBulkSendImportRows,
} from '@documenso/lib/server-only/template/bulk-send-import/bulk-send-import-service';
import { PrismaBulkSendImportStore } from '@documenso/lib/server-only/template/bulk-send-import/prisma-bulk-send-import-store';
import { createDocumentFromTemplate } from '@documenso/lib/server-only/template/create-document-from-template';
import { getTemplateById } from '@documenso/lib/server-only/template/get-template-by-id';
import { prisma } from '@documenso/prisma';
import { msg } from '@lingui/core/macro';
import { createElement } from 'react';

import { getI18nInstance } from '../../../client-only/providers/i18n-server';
import { NEXT_PUBLIC_WEBAPP_URL } from '../../../constants/app';
import { AppError } from '../../../errors/app-error';
import { getEmailContext } from '../../../server-only/email/get-email-context';
import { renderEmailWithI18N } from '../../../utils/render-email-with-i18n';
import type { JobRunIO } from '../../client/_internal/job';
import type { TBulkSendTemplateJobDefinition } from './bulk-send-template';

export const run = async ({
  payload,
  io,
}: {
  payload: TBulkSendTemplateJobDefinition;
  io: JobRunIO;
}) => {
  const { userId, teamId, templateId, importId, rowIds, sendImmediately, requestMetadata } =
    payload;

  const store = new PrismaBulkSendImportStore();

  const bulkImport = await getBulkSendImport({
    store,
    importId,
    userId,
    teamId,
  });

  const template = await getTemplateById({
    id: {
      type: 'templateId',
      id: templateId,
    },
    userId,
    teamId,
  });

  if (!template) {
    throw new Error('Template not found');
  }

  const { recipients } = template;

  const user = await prisma.user.findFirstOrThrow({
    where: {
      id: userId,
    },
    select: {
      email: true,
      name: true,
    },
  });

  const processRow = async (row: TBulkSendImportRow) => {
    const envelope = await io.runTask(
      `create-document-${row.rowNumber}-${row.attempts}`,
      async () => {
        return await createDocumentFromTemplate({
          id: {
            type: 'templateId',
            id: template.id,
          },
          userId,
          teamId,
          recipients: recipients.map((recipient, index) => {
            return {
              id: recipient.id,
              email: row.rowData[`recipient_${index + 1}_email`] || recipient.email,
              name: row.rowData[`recipient_${index + 1}_name`] || recipient.name,
              role: recipient.role,
              signingOrder: recipient.signingOrder,
            };
          }),
          requestMetadata: {
            source: 'app',
            auth: 'session',
            requestMetadata: requestMetadata || {},
          },
        });
      },
    );

    if (sendImmediately) {
      await io.runTask(`send-document-${row.rowNumber}-${row.attempts}`, async () => {
        await sendDocument({
          id: {
            type: 'envelopeId',
            id: envelope.id,
          },
          userId,
          teamId,
          requestMetadata: {
            source: 'app',
            auth: 'session',
            requestMetadata: requestMetadata || {},
          },
        }).catch((err) => {
          console.error(err);

          throw new AppError('DOCUMENT_SEND_FAILED');
        });
      });
    }

    return { envelopeId: envelope.id };
  };

  await processBulkSendImportRows({
    store,
    bulkImport,
    rowIds,
    processRow,
  });

  const updatedImport = await store.getImportById({ id: importId });

  if (!updatedImport) {
    throw new Error(`Bulk send import ${importId} not found after processing`);
  }

  const failedRows = updatedImport.rows.filter(
    (row) => row.status === BULK_SEND_IMPORT_ROW_STATUS.FAILED && row.errorMessage,
  );

  const results = {
    success: updatedImport.successCount,
    failed: updatedImport.failedCount,
    errors: failedRows.map(
      (row) => `Row ${row.rowNumber}: Was unable to be processed - ${row.errorMessage}`,
    ),
  };

  await io.runTask('send-completion-email', async () => {
    const completionTemplate = createElement(BulkSendCompleteEmail, {
      userName: user.name || user.email,
      templateName: template.title,
      totalProcessed: updatedImport.totalRows,
      successCount: results.success,
      failedCount: results.failed,
      errors: results.errors,
      assetBaseUrl: NEXT_PUBLIC_WEBAPP_URL(),
    });

    const { branding, emailLanguage, senderEmail, emailTransport } = await getEmailContext({
      emailType: 'INTERNAL',
      source: {
        type: 'team',
        teamId,
      },
    });

    const i18n = await getI18nInstance(emailLanguage);

    const [html, text] = await Promise.all([
      renderEmailWithI18N(completionTemplate, {
        lang: emailLanguage,
        branding,
      }),
      renderEmailWithI18N(completionTemplate, {
        lang: emailLanguage,
        branding,
        plainText: true,
      }),
    ]);

    await emailTransport.sendMail({
      to: {
        name: user.name || '',
        address: user.email,
      },
      from: senderEmail,
      subject: i18n._(msg`Bulk Send Complete: ${template.title}`),
      html,
      text,
    });
  });
};
