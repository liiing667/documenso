import { z } from 'zod';

import { ZSuccessResponseSchema } from '../../schema';
import type { TrpcRouteMeta } from '../../trpc';
import { ZSigningReminderRecordSchema } from './find-records.types';

export const requeueSigningReminderRecordMeta: TrpcRouteMeta = {
  openapi: {
    method: 'POST',
    path: '/envelope/reminder-records/{id}/requeue',
    summary: 'Requeue a failed signing reminder record',
    description:
      'Re-enqueue a failed reminder for its recipient. Dispatch re-evaluates the latest authorization, signing order and expiry; the same batch/record is retried.',
    tags: ['Envelope'],
  },
};

export const ZRequeueSigningReminderRecordRequestSchema = z.object({
  id: z.string().describe('Signing reminder record ID'),
});

export const ZRequeueSigningReminderRecordResponseSchema = ZSuccessResponseSchema.extend({
  record: ZSigningReminderRecordSchema,
});

export type TRequeueSigningReminderRecordRequest = z.infer<typeof ZRequeueSigningReminderRecordRequestSchema>;
export type TRequeueSigningReminderRecordResponse = z.infer<typeof ZRequeueSigningReminderRecordResponseSchema>;
