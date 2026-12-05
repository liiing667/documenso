import { SigningReminderRecordStatus } from '@prisma/client';
import { z } from 'zod';

import { ZFindResultResponse, ZFindSearchParamsSchema } from '@documenso/lib/types/search-params';

import type { TrpcRouteMeta } from '../../trpc';

export const findSigningReminderRecordsMeta: TrpcRouteMeta = {
  openapi: {
    method: 'GET',
    path: '/envelope/{envelopeId}/reminder-records',
    summary: 'Find signing reminder records',
    description: 'List the reminder batches/records for an envelope, including failed attempts and requeue state.',
    tags: ['Envelope'],
  },
};

export const ZFindSigningReminderRecordsRequestSchema = ZFindSearchParamsSchema.omit({
  query: true,
}).extend({
  envelopeId: z.string().describe('Envelope ID'),
  status: z.nativeEnum(SigningReminderRecordStatus).optional(),
  batchId: z.string().optional(),
});

export const ZSigningReminderRecordSchema = z.object({
  id: z.string(),
  batchId: z.string(),
  envelopeId: z.string(),
  recipientId: z.number(),
  status: z.nativeEnum(SigningReminderRecordStatus),
  scheduledFor: z.date().nullable(),
  expiresAtSnapshot: z.date().nullable(),
  signingOrderSnapshot: z.number().nullable(),
  recipientEmail: z.string(),
  recipientName: z.string(),
  recipientRole: z.string(),
  attempts: z.number(),
  lastError: z.string().nullable(),
  skipReason: z.string().nullable(),
  sentAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  batch: z.object({
    id: z.string(),
    trigger: z.string(),
    status: z.string(),
    total: z.number(),
    sentCount: z.number(),
    failedCount: z.number(),
    skippedCount: z.number(),
    createdAt: z.date(),
    completedAt: z.date().nullable(),
  }),
  recipient: z
    .object({
      token: z.string(),
    })
    .nullable(),
});

export const ZFindSigningReminderRecordsResponseSchema = ZFindResultResponse.extend({
  data: ZSigningReminderRecordSchema.array(),
});

export type TFindSigningReminderRecordsRequest = z.infer<typeof ZFindSigningReminderRecordsRequestSchema>;
export type TFindSigningReminderRecordsResponse = z.infer<typeof ZFindSigningReminderRecordsResponseSchema>;
