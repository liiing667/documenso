import { AdminRuleEngine } from '@documenso/ee/server-only/admin-rules/admin-rule-engine';
import DocumentReminderEmailTemplate from '@documenso/email/templates/document-reminder';
import { prisma } from '@documenso/prisma';
import { msg } from '@lingui/core/macro';
import {
  DocumentDistributionMethod,
  DocumentStatus,
  OrganisationType,
  RecipientRole,
  SendStatus,
  SigningReminderRecordStatus,
  SigningStatus,
  WebhookTriggerEvents,
} from '@prisma/client';
import { createElement } from 'react';

import { getI18nInstance } from '../../../client-only/providers/i18n-server';
import { NEXT_PUBLIC_WEBAPP_URL } from '../../../constants/app';
import { RECIPIENT_ROLES_DESCRIPTION } from '../../../constants/recipient-roles';
import { buildEnvelopeEmailHeaders } from '../../../server-only/email/build-envelope-email-headers';
import { getEmailContext } from '../../../server-only/email/get-email-context';
import { assertOrganisationRatesAndLimits } from '../../../server-only/rate-limit/assert-organisation-rates-and-limits';
import { evaluateRecipientReminderEligibility } from '../../../server-only/recipient/reminder-eligibility';
import {
  createSigningReminderBatch,
  syncSigningReminderBatchCounts,
} from '../../../server-only/recipient/signing-reminder-records';
import { updateRecipientNextReminder } from '../../../server-only/recipient/update-recipient-next-reminder';
import { triggerWebhook } from '../../../server-only/webhooks/trigger/trigger-webhook';
import { DOCUMENT_AUDIT_LOG_TYPE, DOCUMENT_EMAIL_TYPE } from '../../../types/document-audit-logs';
import { extractDerivedDocumentEmailSettings } from '../../../types/document-email';
import { mapEnvelopeToWebhookDocumentPayload, ZWebhookDocumentSchema } from '../../../types/webhook-payload';
import { evaluateQueuedReminderSchedule, REMINDER_SKIP_REASON } from '../../../utils/reminder-scheduling';
import { createDocumentAuditLogData } from '../../../utils/document-audit-logs';
import { renderCustomEmailTemplate } from '../../../utils/render-custom-email-template';
import { renderEmailWithI18N } from '../../../utils/render-email-with-i18n';
import { shouldShowNewAccountWarning } from '../../../utils/sender-trust';
import type { JobRunIO } from '../../client/_internal/job';
import type { TProcessSigningReminderJobDefinition } from './process-signing-reminder';

const truncateError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);

  return message.slice(0, 2000);
};

export const run = async ({ payload, io }: { payload: TProcessSigningReminderJobDefinition; io: JobRunIO }) => {
  const { recipientId, recordId, batchId, scheduledFor, isRequeue = false } = payload;
  const now = new Date();

  // Load the latest recipient + envelope before doing anything. The queue
  // payload only carries ids; every scheduling decision below is made against
  // the current rows so an admin extension, order change, role update or
  // resend after the sweep cannot be ignored.
  const latestRecipient = await prisma.recipient.findFirst({
    where: { id: recipientId },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      signingStatus: true,
      sendStatus: true,
      expiresAt: true,
      signingOrder: true,
      documentDeletedAt: true,
      nextReminderAt: true,
      envelope: {
        select: {
          id: true,
          teamId: true,
          status: true,
          deletedAt: true,
          signatureLevel: true,
          documentMeta: {
            select: {
              signingOrder: true,
            },
          },
          recipients: {
            select: {
              id: true,
              role: true,
              signingStatus: true,
              signingOrder: true,
            },
          },
        },
      },
    },
  });

  if (!latestRecipient?.envelope) {
    io.logger.warn(`Recipient ${recipientId} not found`);
    return;
  }

  const eligibility = evaluateRecipientReminderEligibility({
    recipient: latestRecipient,
    envelope: latestRecipient.envelope,
    now,
  });

  if (!eligibility.eligible) {
    io.logger.info(`Recipient ${recipientId} no longer eligible for reminder (${eligibility.reason}), skipping`);

    if (recordId) {
      await prisma.signingReminderRecord.updateMany({
        where: { id: recordId, status: SigningReminderRecordStatus.QUEUED },
        data: {
          status: SigningReminderRecordStatus.SKIPPED,
          skipReason: eligibility.reason,
        },
      });

      if (batchId) {
        await syncSigningReminderBatchCounts(batchId);
      }
    }

    return;
  }

  const scheduleDecision = evaluateQueuedReminderSchedule({
    scheduledFor,
    currentNextReminderAt: latestRecipient.nextReminderAt,
    now,
    isRequeue,
  });

  if (!scheduleDecision.shouldSend) {
    io.logger.info(`Queued reminder for recipient ${recipientId} is stale (${scheduleDecision.reason}), standing down`);

    if (recordId) {
      await prisma.signingReminderRecord.updateMany({
        where: { id: recordId, status: SigningReminderRecordStatus.QUEUED },
        data: {
          status: SigningReminderRecordStatus.SKIPPED,
          skipReason: scheduleDecision.reason,
        },
      });

      if (batchId) {
        await syncSigningReminderBatchCounts(batchId);
      }
    }

    return;
  }

  // Atomically claim this reminder by setting lastReminderSentAt and clearing
  // nextReminderAt so no other sweep picks it up. The conditional
  // nextReminderAt guard closes the read-then-claim race for sweep runs; an
  // explicit requeue overrides the recomputed cycle schedule.
  const claimWhere = {
    id: recipientId,
    signingStatus: SigningStatus.NOT_SIGNED,
    sendStatus: SendStatus.SENT,
    role: { not: RecipientRole.CC },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    ...(!isRequeue && latestRecipient.nextReminderAt ? { nextReminderAt: { lte: now } } : {}),
    envelope: {
      status: DocumentStatus.PENDING,
      deletedAt: null,
    },
  };

  const updatedCount = await prisma.recipient.updateMany({
    where: claimWhere,
    data: {
      lastReminderSentAt: now,
      nextReminderAt: null,
      reminderCount: { increment: 1 },
    },
  });

  if (updatedCount.count === 0) {
    io.logger.info(`Recipient ${recipientId} lost the reminder claim, skipping`);

    if (recordId) {
      await prisma.signingReminderRecord.updateMany({
        where: { id: recordId, status: SigningReminderRecordStatus.QUEUED },
        data: {
          status: SigningReminderRecordStatus.SKIPPED,
          skipReason: 'claim-lost',
        },
      });

      if (batchId) {
        await syncSigningReminderBatchCounts(batchId);
      }
    }

    return;
  }

  // Resolve the durable record this attempt belongs to. Sweep/requeue runs
  // carry the record created by the dispatcher; direct job callers (tests,
  // ad-hoc triggers) get an on-the-fly batch so every send is still recorded.
  let activeRecordId = recordId;
  let activeBatchId = batchId;

  if (activeRecordId) {
    await prisma.signingReminderRecord.update({
      where: { id: activeRecordId },
      data: {
        status: SigningReminderRecordStatus.QUEUED,
        attempts: { increment: 1 },
        lastError: null,
      },
    });
  } else {
    const { batch, records } = await createSigningReminderBatch({
      trigger: 'MANUAL',
      envelopeId: latestRecipient.envelope.id,
      teamId: latestRecipient.envelope.teamId,
      records: [
        {
          recipient: {
            id: latestRecipient.id,
            email: latestRecipient.email,
            name: latestRecipient.name,
            role: latestRecipient.role,
            expiresAt: latestRecipient.expiresAt,
            signingOrder: latestRecipient.signingOrder,
          },
          scheduledFor: latestRecipient.nextReminderAt,
        },
      ],
    });

    activeBatchId = batch.id;
    activeRecordId = records[0]!.id;
  }

  const markRecord = async (
    outcome:
      | { status: typeof SigningReminderRecordStatus.SENT; sentAt: Date }
      | { status: typeof SigningReminderRecordStatus.FAILED; lastError: string }
      | { status: typeof SigningReminderRecordStatus.SKIPPED; skipReason: string },
  ) => {
    if (!activeRecordId) {
      return;
    }

    await prisma.signingReminderRecord.update({
      where: { id: activeRecordId },
      data: {
        ...(outcome.status === SigningReminderRecordStatus.SENT
          ? { status: outcome.status, sentAt: outcome.sentAt, lastError: null }
          : {}),
        ...(outcome.status === SigningReminderRecordStatus.FAILED
          ? { status: outcome.status, lastError: outcome.lastError }
          : {}),
        ...(outcome.status === SigningReminderRecordStatus.SKIPPED
          ? { status: outcome.status, skipReason: outcome.skipReason }
          : {}),
      },
    });

    if (activeBatchId) {
      await syncSigningReminderBatchCounts(activeBatchId);
    }
  };

  const recipient = await prisma.recipient.findFirst({
    where: { id: recipientId },
    include: {
      envelope: {
        include: {
          documentMeta: true,
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              createdAt: true,
              twoFactorEnabled: true,
              disabled: true,
            },
          },
          recipients: true,
          team: {
            select: {
              id: true,
              url: true,
              name: true,
            },
          },
        },
      },
    },
  });

  if (!recipient) {
    io.logger.warn(`Recipient ${recipientId} not found after claim`);
    return;
  }

  const { envelope } = recipient;

  if (!envelope.documentMeta) {
    io.logger.warn(`Envelope ${envelope.id} missing documentMeta`);
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: REMINDER_SKIP_REASON.NOT_ELIGIBLE,
    });
    return;
  }

  // Re-validate against the fully loaded aggregate (includes all recipients
  // and the current meta) right before the side effects.
  const postClaimEligibility = evaluateRecipientReminderEligibility({
    recipient,
    envelope,
    now,
  });

  if (!postClaimEligibility.eligible) {
    io.logger.info(`Recipient ${recipientId} became ineligible after claim (${postClaimEligibility.reason}), skipping`);
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: postClaimEligibility.reason,
    });
    return;
  }

  // Skip if distribution method is NONE (manual link sharing, no emails).
  if (envelope.documentMeta.distributionMethod === DocumentDistributionMethod.NONE) {
    io.logger.info(`Envelope ${envelope.id} uses manual distribution, skipping email reminder`);
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: REMINDER_SKIP_REASON.DISTRIBUTION_MANUAL,
    });
    return;
  }

  if (!extractDerivedDocumentEmailSettings(envelope.documentMeta).recipientSigningRequest) {
    io.logger.info(`Envelope ${envelope.id} has email signing requests disabled, skipping`);
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: REMINDER_SKIP_REASON.EMAIL_DISABLED,
    });
    return;
  }

  const {
    branding,
    emailLanguage,
    organisationType,
    organisationName,
    senderEmail,
    replyToEmail,
    organisationId,
    claims,
    emailsDisabled,
    emailTransport,
  } = await getEmailContext({
    emailType: 'RECIPIENT',
    source: {
      type: 'team',
      teamId: envelope.teamId,
    },
    meta: envelope.documentMeta,
  });

  // Don't send reminders if the owner is disabled (e.g. banned) or the organisation
  // has email sending disabled.
  if (envelope.user.disabled || emailsDisabled) {
    io.logger.info(`Envelope ${envelope.id} skipping reminder: owner disabled or organisation emails disabled`);
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: REMINDER_SKIP_REASON.OWNER_DISABLED,
    });
    return;
  }

  // Reminders go through the "Email sent" rules, like a manual resend, built from what's already
  // loaded so they cost no extra query. A blocked reminder ends the recipient's automatic reminders:
  // the claim above cleared `nextReminderAt`, and returning here keeps it cleared. So does a rule that
  // turns off the organisation's emails, as if they were already off.
  const adminRuleEngine = new AdminRuleEngine();

  const { isBlocked, hasDisabledEmails } = await adminRuleEngine.run({
    trigger: 'EMAIL_SENT',
    envelope: {
      ...envelope,
      team: {
        ...envelope.team,
        organisation: {
          id: organisationId,
          type: organisationType,
          name: organisationName,
          organisationClaim: claims,
        },
      },
    },
    sender: envelope.user,
    emailType: 'reminder',
    recipients: [recipient],
  });

  if (isBlocked || hasDisabledEmails) {
    io.logger.info(`Envelope ${envelope.id} ending reminders for recipient ${recipient.id}: stopped by an admin rule`);
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: REMINDER_SKIP_REASON.ADMIN_RULE_BLOCKED,
    });
    return;
  }

  const i18n = await getI18nInstance(emailLanguage);

  const recipientActionVerb = i18n._(RECIPIENT_ROLES_DESCRIPTION[recipient.role].actionVerb).toLowerCase();

  let emailSubject = i18n._(msg`Reminder: Please ${recipientActionVerb} the document "${envelope.title}"`);

  if (organisationType === OrganisationType.ORGANISATION) {
    emailSubject = i18n._(msg`Reminder: ${envelope.team.name} invited you to ${recipientActionVerb} a document`);
  }

  const customEmailTemplate = {
    'signer.name': recipient.name,
    'signer.email': recipient.email,
    'document.name': envelope.title,
  };

  if (envelope.documentMeta.subject) {
    emailSubject = renderCustomEmailTemplate(
      i18n._(msg`Reminder: ${envelope.documentMeta.subject}`),
      customEmailTemplate,
    );
  }

  const emailMessage = envelope.documentMeta.message
    ? renderCustomEmailTemplate(envelope.documentMeta.message, customEmailTemplate)
    : undefined;

  const assetBaseUrl = NEXT_PUBLIC_WEBAPP_URL() || 'http://localhost:3000';
  const signDocumentLink = `${NEXT_PUBLIC_WEBAPP_URL()}/sign/${recipient.token}`;
  const reportUrl = `${NEXT_PUBLIC_WEBAPP_URL()}/report/${recipient.token}`;

  // Meter reminder emails against the organisation email quota/stats. Reminders
  // are unsolicited (the recipient didn't opt in to them) and can recur, so they
  // must be bounded by the same org limits as other outbound emails.
  const isRateLimited = await assertOrganisationRatesAndLimits({
    organisationId,
    organisationClaim: claims,
    type: 'email',
    count: 1,
  })
    .then(() => false)
    .catch((_err) => {
      io.logger.warn({
        msg: 'Signing reminder dropped: org email limit exceeded',
        organisationId,
        recipientId: recipient.id,
        envelopeId: envelope.id,
      });

      return true;
    });

  if (isRateLimited) {
    await markRecord({
      status: SigningReminderRecordStatus.SKIPPED,
      skipReason: REMINDER_SKIP_REASON.RATE_LIMITED,
    });

    // The claim already advanced the cycle counter; re-arm the next slot so
    // quota recovery does not strand the recipient.
    if (recipient.sentAt) {
      await updateRecipientNextReminder({
        recipientId: recipient.id,
        envelopeId: envelope.id,
        sentAt: recipient.sentAt,
        lastReminderSentAt: now,
        reminderCount: recipient.reminderCount,
      });
    }

    return;
  }

  try {
    io.logger.info(
      `Sending signing reminder for envelope ${envelope.id} to recipient ${recipient.id} (${recipient.email})`,
    );

    const showNewAccountWarning =
      recipient.email !== envelope.user.email &&
      shouldShowNewAccountWarning({
        userCreatedAt: envelope.user.createdAt,
        organisationClaim: claims,
      });

    const template = createElement(DocumentReminderEmailTemplate, {
      recipientName: recipient.name,
      documentName: envelope.title,
      assetBaseUrl,
      signDocumentLink,
      customBody: emailMessage,
      role: recipient.role,
      reportUrl,
      newAccountWarningSenderEmail: showNewAccountWarning ? envelope.user.email : undefined,
    });

    const [html, text] = await Promise.all([
      renderEmailWithI18N(template, { lang: emailLanguage, branding }),
      renderEmailWithI18N(template, {
        lang: emailLanguage,
        branding,
        plainText: true,
      }),
    ]);

    await emailTransport.sendMail({
      to: {
        name: recipient.name,
        address: recipient.email,
      },
      from: senderEmail,
      replyTo: replyToEmail,
      subject: emailSubject,
      html,
      text,
      headers: buildEnvelopeEmailHeaders({
        userId: envelope.userId,
        envelopeId: envelope.id,
        teamId: envelope.teamId,
      }),
    });

    await prisma.documentAuditLog.create({
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.EMAIL_SENT,
        envelopeId: envelope.id,
        data: {
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          recipientId: recipient.id,
          recipientRole: recipient.role,
          emailType: DOCUMENT_EMAIL_TYPE.REMINDER,
          isResending: false,
        },
      }),
    });

    await triggerWebhook({
      event: WebhookTriggerEvents.DOCUMENT_REMINDER_SENT,
      data: ZWebhookDocumentSchema.parse(mapEnvelopeToWebhookDocumentPayload(envelope)),
      userId: envelope.userId,
      teamId: envelope.teamId,
    });

    await markRecord({
      status: SigningReminderRecordStatus.SENT,
      sentAt: new Date(),
    });
  } catch (error) {
    // Record the failure durably so the records page can offer the requeue
    // entry instead of losing the attempt in job logs. The cycle is re-armed
    // below; the explicit requeue retries this exact recipient/record.
    io.logger.error({
      msg: 'Signing reminder send failed',
      recipientId: recipient.id,
      envelopeId: envelope.id,
      error: truncateError(error),
    });

    await markRecord({
      status: SigningReminderRecordStatus.FAILED,
      lastError: truncateError(error),
    });
  }

  // reminderCount was incremented in the atomic claim above, so the value read
  // here includes the reminder we just processed and gates the next one.
  // A failed send still advances the schedule (the next recurring slot), while
  // the FAILED record remains available for an immediate manual requeue.
  if (recipient.sentAt) {
    await updateRecipientNextReminder({
      recipientId: recipient.id,
      envelopeId: envelope.id,
      sentAt: recipient.sentAt,
      lastReminderSentAt: now,
      reminderCount: recipient.reminderCount,
    });
  }
};
