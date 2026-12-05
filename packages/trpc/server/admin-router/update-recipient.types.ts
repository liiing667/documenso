import { zEmail } from '@documenso/lib/utils/zod';
import { z } from 'zod';

export const ZUpdateRecipientRequestSchema = z.object({
  id: z.number().min(1),
  name: z.string().optional(),
  email: zEmail().optional(),
  role: z.enum(['CC', 'SIGNER', 'VIEWER', 'APPROVER', 'ASSISTANT']).optional(),
  // Admin deadline extension/shortening. Reminder dispatch re-reads this
  // live, so queued reminders obey the new deadline without rescheduling.
  expiresAt: z.coerce.date().nullable().optional(),
});

export const ZUpdateRecipientResponseSchema = z.void();

export type TUpdateRecipientRequest = z.infer<typeof ZUpdateRecipientRequestSchema>;
export type TUpdateRecipientResponse = z.infer<typeof ZUpdateRecipientResponseSchema>;
