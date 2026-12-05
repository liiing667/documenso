import { prisma } from '@documenso/prisma';
import {
  type SigningReminderBatch,
  type SigningReminderBatchTrigger,
  type SigningReminderRecord,
  SigningReminderRecordStatus,
} from '@prisma/client';

import { summarizeReminderBatchRecords } from '../../utils/reminder-scheduling';

export type CreateReminderBatchRecordInput = {
  recipient: {
    id: number;
    email: string;
    name: string;
    role: SigningReminderRecord['recipientRole'];
    expiresAt: Date | null;
    signingOrder: number | null;
  };
  scheduledFor: Date | null;
};

export type CreateSigningReminderBatchOptions = {
  trigger: SigningReminderBatchTrigger;
  envelopeId: string;
  teamId?: number | null;
  actorUserId?: number | null;
  records: CreateReminderBatchRecordInput[];
};

/**
 * Persist one reminder batch and its QUEUED records in a single transaction.
 * The record snapshots are audit data; dispatch eligibility is always
 * re-evaluated against live recipient rows in the process job.
 */
export const createSigningReminderBatch = async ({
  trigger,
  envelopeId,
  teamId,
  actorUserId,
  records,
}: CreateSigningReminderBatchOptions): Promise<{
  batch: SigningReminderBatch;
  records: SigningReminderRecord[];
}> => {
  return await prisma.$transaction(async (tx) => {
    const batch = await tx.signingReminderBatch.create({
      data: {
        trigger,
        envelopeId,
        teamId: teamId ?? null,
        actorUserId: actorUserId ?? null,
        total: records.length,
        status: 'RUNNING',
      },
    });

    const createdRecords = await Promise.all(
      records.map(({ recipient, scheduledFor }) =>
        tx.signingReminderRecord.create({
          data: {
            batchId: batch.id,
            envelopeId,
            recipientId: recipient.id,
            status: SigningReminderRecordStatus.QUEUED,
            scheduledFor,
            expiresAtSnapshot: recipient.expiresAt,
            signingOrderSnapshot: recipient.signingOrder,
            recipientEmail: recipient.email,
            recipientName: recipient.name,
            recipientRole: recipient.role,
          },
        }),
      ),
    );

    return {
      batch,
      records: createdRecords,
    };
  });
};

/** Recompute the denormalised batch counters from its records. */
export const syncSigningReminderBatchCounts = async (batchId: string): Promise<void> => {
  const records = await prisma.signingReminderRecord.findMany({
    where: {
      batchId,
    },
    select: {
      status: true,
    },
  });

  const counts = summarizeReminderBatchRecords(records);

  await prisma.signingReminderBatch.update({
    where: {
      id: batchId,
    },
    data: {
      total: counts.total,
      sentCount: counts.sentCount,
      failedCount: counts.failedCount,
      skippedCount: counts.skippedCount,
      status: counts.isComplete ? 'COMPLETED' : 'RUNNING',
      completedAt: counts.isComplete ? new Date() : null,
    },
  });
};

export type FindSigningReminderRecordsOptions = {
  envelopeId: string;
  page: number;
  perPage: number;
  status?: SigningReminderRecordStatus;
  batchId?: string;
};

export const findSigningReminderRecords = async ({
  envelopeId,
  page,
  perPage,
  status,
  batchId,
}: FindSigningReminderRecordsOptions) => {
  const where = {
    envelopeId,
    ...(status ? { status } : {}),
    ...(batchId ? { batchId } : {}),
  };

  const [data, count] = await Promise.all([
    prisma.signingReminderRecord.findMany({
      where,
      include: {
        batch: true,
        recipient: {
          select: {
            token: true,
          },
        },
      },
      skip: Math.max(page - 1, 0) * perPage,
      take: perPage,
      orderBy: {
        createdAt: 'desc',
      },
    }),
    prisma.signingReminderRecord.count({
      where,
    }),
  ]);

  return {
    data,
    count,
  };
};

export const findSigningReminderBatches = async ({
  envelopeId,
  page,
  perPage,
}: {
  envelopeId: string;
  page: number;
  perPage: number;
}) => {
  const [data, count] = await Promise.all([
    prisma.signingReminderBatch.findMany({
      where: {
        envelopeId,
      },
      include: {
        records: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
      skip: Math.max(page - 1, 0) * perPage,
      take: perPage,
      orderBy: {
        createdAt: 'desc',
      },
    }),
    prisma.signingReminderBatch.count({
      where: {
        envelopeId,
      },
    }),
  ]);

  return {
    data,
    count,
  };
};
