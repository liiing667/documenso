import { jobs } from '../../jobs/client';
import type { JobRunIO } from '../../jobs/client/_internal/job';
import { prisma } from '@documenso/prisma';
import {
  DocumentStatus,
  RecipientRole,
  SendStatus,
  SigningStatus,
  type SigningReminderBatchTrigger,
} from '@prisma/client';

import { evaluateRecipientReminderEligibility } from './reminder-eligibility';
import { createSigningReminderBatch } from './signing-reminder-records';

export type DispatchSigningRemindersOptions = {
  now?: Date;
  /** Scope the dispatch to a single envelope (manual "send now"). Omit for the global sweep. */
  envelopeId?: string;
  trigger: SigningReminderBatchTrigger;
  actorUserId?: number | null;
  io?: Pick<JobRunIO, 'logger'>;
};

export type DispatchSigningRemindersResult = {
  batchIds: string[];
  dueCount: number;
  eligibleCount: number;
  dispatchedCount: number;
};

/**
 * Find due reminder recipients, re-evaluate their LIVE eligibility
 * (authorization/role, signing order, expiry, envelope state), persist one
 * batch with QUEUED records and enqueue the per-recipient process jobs.
 *
 * Shared by the cron sweep and the manual records-page trigger so both paths
 * obey the same latest state.
 */
export const dispatchSigningReminders = async ({
  now = new Date(),
  envelopeId,
  trigger,
  actorUserId = null,
  io,
}: DispatchSigningRemindersOptions): Promise<DispatchSigningRemindersResult> => {
  const logger = io?.logger ?? console;

  const dueRecipients = await prisma.recipient.findMany({
    where: {
      nextReminderAt: {
        lte: now,
      },
      signingStatus: SigningStatus.NOT_SIGNED,
      sendStatus: SendStatus.SENT,
      role: {
        not: RecipientRole.CC,
      },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      envelope: {
        status: DocumentStatus.PENDING,
        deletedAt: null,
        ...(envelopeId ? { id: envelopeId } : {}),
      },
    },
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
    take: 1000,
  });

  const eligibleRecipients = dueRecipients.filter((recipient) => {
    const decision = evaluateRecipientReminderEligibility({
      recipient,
      envelope: recipient.envelope,
      now,
    });

    if (!decision.eligible) {
      logger.info?.(`Recipient ${recipient.id} skipped for signing reminder: ${decision.reason}`);
    }

    return decision.eligible;
  });

  if (eligibleRecipients.length === 0) {
    logger.info?.('No recipients are currently eligible for signing reminders');

    return {
      batchIds: [],
      dueCount: dueRecipients.length,
      eligibleCount: 0,
      dispatchedCount: 0,
    };
  }

  // A batch belongs to one envelope (the records page is envelope-scoped),
  // so a global sweep produces one batch per affected envelope.
  const recipientsByEnvelope = new Map<string, typeof eligibleRecipients>();

  for (const recipient of eligibleRecipients) {
    const list = recipientsByEnvelope.get(recipient.envelope.id) ?? [];
    list.push(recipient);
    recipientsByEnvelope.set(recipient.envelope.id, list);
  }

  const batchIds: string[] = [];
  let dispatchedCount = 0;

  for (const [envelopeId, recipientsInEnvelope] of recipientsByEnvelope) {
    const teamId = recipientsInEnvelope[0]?.envelope.teamId ?? null;

    const { batch, records } = await createSigningReminderBatch({
      trigger,
      envelopeId,
      teamId,
      actorUserId,
      records: recipientsInEnvelope.map((recipient) => ({
        recipient: {
          id: recipient.id,
          email: recipient.email,
          name: recipient.name,
          role: recipient.role,
          expiresAt: recipient.expiresAt,
          signingOrder: recipient.signingOrder,
        },
        scheduledFor: recipient.nextReminderAt,
      })),
    });

    batchIds.push(batch.id);

    await Promise.allSettled(
      records.map(async (record) => {
        const recipient = recipientsInEnvelope.find((candidate) => candidate.id === record.recipientId);

        await jobs.triggerJob({
          name: 'internal.process-signing-reminder',
          payload: {
            recipientId: record.recipientId,
            recordId: record.id,
            batchId: batch.id,
            scheduledFor: recipient?.nextReminderAt ? recipient.nextReminderAt.toISOString() : undefined,
          },
        });

        dispatchedCount += 1;
      }),
    );

    logger.info?.(
      `Signing reminder batch ${batch.id} for envelope ${envelopeId}: queued ${records.length} recipient(s)`,
    );
  }

  return {
    batchIds,
    dueCount: dueRecipients.length,
    eligibleCount: eligibleRecipients.length,
    dispatchedCount,
  };
};
