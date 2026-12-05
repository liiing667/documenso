import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getEnvelopeWhereInput } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { dispatchSigningReminders } from '@documenso/lib/server-only/recipient/dispatch-signing-reminders';
import { prisma } from '@documenso/prisma';

import { authenticatedProcedure } from '../../trpc';
import {
  triggerSigningReminderBatchMeta,
  ZTriggerSigningReminderBatchRequestSchema,
  ZTriggerSigningReminderBatchResponseSchema,
} from './trigger-batch.types';

export const triggerSigningReminderBatchRoute = authenticatedProcedure
  .meta(triggerSigningReminderBatchMeta)
  .input(ZTriggerSigningReminderBatchRequestSchema)
  .output(ZTriggerSigningReminderBatchResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { envelopeId } = input;

    ctx.logger.info({
      input: {
        envelopeId,
      },
    });

    const { envelopeWhereInput } = await getEnvelopeWhereInput({
      id: {
        type: 'envelopeId',
        id: envelopeId,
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

    const result = await dispatchSigningReminders({
      envelopeId,
      trigger: 'MANUAL',
      actorUserId: ctx.user.id,
    });

    return {
      success: true,
      ...result,
    };
  });
