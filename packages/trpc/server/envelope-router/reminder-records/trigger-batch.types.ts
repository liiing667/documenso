import { z } from 'zod';

import { ZSuccessResponseSchema } from '../../schema';
import type { TrpcRouteMeta } from '../../trpc';

export const triggerSigningReminderBatchMeta: TrpcRouteMeta = {
  openapi: {
    method: 'POST',
    path: '/envelope/{envelopeId}/reminder-records/trigger',
    summary: 'Trigger a signing reminder batch',
    description:
      'Run the due-reminder selection for one envelope immediately. Eligibility (latest authorization, signing order and expiry) is re-evaluated at dispatch.',
    tags: ['Envelope'],
  },
};

export const ZTriggerSigningReminderBatchRequestSchema = z.object({
  envelopeId: z.string().describe('Envelope ID'),
});

export const ZTriggerSigningReminderBatchResponseSchema = ZSuccessResponseSchema.extend({
  batchIds: z.array(z.string()),
  dueCount: z.number(),
  eligibleCount: z.number(),
  dispatchedCount: z.number(),
});

export type TTriggerSigningReminderBatchRequest = z.infer<typeof ZTriggerSigningReminderBatchRequestSchema>;
export type TTriggerSigningReminderBatchResponse = z.infer<typeof ZTriggerSigningReminderBatchResponseSchema>;
