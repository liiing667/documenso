import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getEnvelopeWhereInput } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { findSigningReminderRecords } from '@documenso/lib/server-only/recipient/signing-reminder-records';
import { prisma } from '@documenso/prisma';

import { authenticatedProcedure } from '../../trpc';
import {
  findSigningReminderRecordsMeta,
  ZFindSigningReminderRecordsRequestSchema,
  ZFindSigningReminderRecordsResponseSchema,
} from './find-records.types';

export const findSigningReminderRecordsRoute = authenticatedProcedure
  .meta(findSigningReminderRecordsMeta)
  .input(ZFindSigningReminderRecordsRequestSchema)
  .output(ZFindSigningReminderRecordsResponseSchema)
  .query(async ({ input, ctx }) => {
    const { envelopeId, page = 1, perPage = 20, status, batchId } = input;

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

    const { data, count } = await findSigningReminderRecords({
      envelopeId,
      page: Math.max(page, 1),
      perPage: Math.min(perPage, 100),
      status,
      batchId,
    });

    return {
      data,
      count,
      currentPage: Math.max(page, 1),
      perPage,
      totalPages: Math.ceil(count / Math.min(perPage, 100)),
    };
  });
