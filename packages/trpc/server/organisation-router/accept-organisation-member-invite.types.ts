import { z } from 'zod';

export const ZAcceptOrganisationMemberInviteRequestSchema = z.object({
  token: z.string(),
  version: z.number().int().nonnegative().optional(),
});

export const ZAcceptOrganisationMemberInviteResponseSchema = z.void();

export type TAcceptOrganisationMemberInviteResponse = z.infer<typeof ZAcceptOrganisationMemberInviteResponseSchema>;
