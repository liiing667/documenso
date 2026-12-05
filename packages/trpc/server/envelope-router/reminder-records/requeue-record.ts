import { jobs } from '@documenso/lib/jobs/client';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getEnvelopeWhereInput } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { prisma } from '@documenso/prisma';
import { SigningReminderRecordStatus } from '@prisma/client';

import { authenticatedProcedure } from '../../trpc';
import {
  requeueSigningReminderRecordMeta,
  ZRequeueSigningReminderRecordRequestSchema,
  ZRequeueSigningReminderRecordResponseSchema,
} from './requeue-record.types';

export const requeueSigningReminderRecordRoute = authenticatedProcedure
  .meta(requeueSigningReminderRecordMeta)
  .input(ZRequeueSigningReminderRecordRequestSchema)
  .output(ZRequeueSigningReminderRecordResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { id } = input;

    ctx.logger.info({
      input: {
        recordId: id,
      },
    });

    const record = await prisma.signingReminderRecord.findUnique({
      where: {
        id,
      },
    });

    if (!record) {
      throw new AppError(AppErrorCode.NOT_FOUND, {
        message: 'Reminder record not found',
      });
    }

    const { envelopeWhereInput } = await getEnvelopeWhereInput({
      id: {
        type: 'envelopeId',
        id: record.envelopeId,
      },
      type: null,
      userId: ctx.user.id,
      teamId: ctx.teamId,
    });

    const envelope = await prisma.envelope.findUnique({
      where: envelopeWhereInput,
      select: {
        id: true,
      },
    });

    if (!envelope) {
      throw new AppError(AppErrorCode.NOT_FOUND);
    }

    if (record.status !== SigningReminderRecordStatus.FAILED) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, {
        message: 'Only failed reminder records can be requeued',
      });
    }

    const updatedRecord = await prisma.signingReminderRecord.update({
      where: {
        id: record.id,
      },
      data: {
        status: SigningReminderRecordStatus.QUEUED,
        skipReason: null,
      },
      include: {
        batch: true,
        recipient: {
          select: {
            token: true,
          },
        },
      },
    });

    await jobs.triggerJob({
      name: 'internal.process-signing-reminder',
      payload: {
        recipientId: record.recipientId,
        recordId: record.id,
        batchId: record.batchId,
        scheduledFor: record.scheduledFor ? record.scheduledFor.toISOString() : undefined,
        isRequeue: true,
      },
    });

    return {
      success: true,
      record: updatedRecord,
    };
  });
