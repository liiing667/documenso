import { prisma } from '@documenso/prisma';
import { DocumentStatus, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';

import { isRecipientEligibleForReminder } from '../../../server-only/recipient/reminder-eligibility';
import { jobs } from '../../client';
import type { JobRunIO } from '../../client/_internal/job';
import type { TSendSigningRemindersSweepJobDefinition } from './send-signing-reminders-sweep';

export const run = async ({ io }: { payload: TSendSigningRemindersSweepJobDefinition; io: JobRunIO }) => {
  const now = new Date();

  const recipients = await prisma.recipient.findMany({
    where: {
      nextReminderAt: { lte: now },
      signingStatus: SigningStatus.NOT_SIGNED,
      sendStatus: SendStatus.SENT,
      role: { not: RecipientRole.CC },
      // Skip recipients whose signing deadline has passed. `expiresAt`
      // is the source of truth — the expiration sweep asynchronously
      // sets `expirationNotifiedAt`, so filtering on `expiresAt` also
      // covers the window before the expiration sweep runs.
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      envelope: {
        status: DocumentStatus.PENDING,
        deletedAt: null,
      },
    },
    select: {
      id: true,
      role: true,
      signingStatus: true,
      sendStatus: true,
      expiresAt: true,
      signingOrder: true,
      nextReminderAt: true,
      envelope: {
        select: {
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
    take: 1000,
  });

  if (recipients.length === 0) {
    io.logger.info('No recipients need signing reminders');
    return;
  }

  // The database filter cannot see signing order, so drop any recipient whose
  // turn has not arrived since the reminder was scheduled.
  const eligibleRecipients = recipients.filter((recipient) =>
    isRecipientEligibleForReminder({
      recipient,
      envelope: recipient.envelope,
      now,
    }),
  );

  if (eligibleRecipients.length === 0) {
    io.logger.info('No recipients are currently eligible for signing reminders');
    return;
  }

  io.logger.info(`Found ${eligibleRecipients.length} recipients needing signing reminders`);

  await Promise.allSettled(
    eligibleRecipients.map(async (recipient) => {
      const scheduledFor = recipient.nextReminderAt;

      if (!scheduledFor) {
        return;
      }

      await jobs.triggerJob({
        name: 'internal.process-signing-reminder',
        payload: {
          recipientId: recipient.id,
          scheduledFor: scheduledFor.toISOString(),
        },
      });
    }),
  );
};
