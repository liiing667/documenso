import { z } from 'zod';

export const ZDeclineOrganisationMemberInviteRequestSchema = z.object({
  token: z.string(),
  version: z.number().int().nonnegative().optional(),
});

export const ZDeclineOrganisationMemberInviteResponseSchema = z.void();

export type TDeclineOrganisationMemberInviteResponse = z.infer<typeof ZDeclineOrganisationMemberInviteResponseSchema>;
