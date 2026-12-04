import { OrganisationMemberInviteStatus, type Prisma } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';

export type TerminalOrganisationMemberInviteStatus =
  | OrganisationMemberInviteStatus.ACCEPTED
  | OrganisationMemberInviteStatus.DECLINED;

/**
 * Claim a Pending organisation invitation for a terminal transition using a
 * versioned conditional update.
 *
 * This is the single concurrency gate shared by accept and decline. The
 * `status: PENDING` predicate is the state guard and `version` is the
 * optimistic token of the row the caller read; both must match for the
 * transition to happen. The version is incremented on success so any stale
 * concurrent transition fails its claim instead of overwriting the result.
 *
 * Returns `true` when this call won the transition, `false` when the row
 * was already moved (accepted, declined or version-advanced) by another
 * request.
 */
export const claimPendingOrganisationMemberInvite = async (
  client: Prisma.TransactionClient,
  options: {
    id: string;
    version: number;
    nextStatus: TerminalOrganisationMemberInviteStatus;
  },
): Promise<boolean> => {
  const { id, version, nextStatus } = options;

  const result = await client.organisationMemberInvite.updateMany({
    where: {
      id,
      status: OrganisationMemberInviteStatus.PENDING,
      version,
    },
    data: {
      status: nextStatus,
      version: {
        increment: 1,
      },
    },
  });

  return result.count === 1;
};

/**
 * Throw the conflict error used when an accept/decline/revoke request is
 * based on a stale invitation version or a terminal state that cannot be
 * transitioned again. Callers (and the UI) should reload the invitation to
 * render its authoritative state.
 */
export const throwOrganisationInvitationStateConflict = (message?: string): never => {
  throw new AppError(AppErrorCode.ORGANISATION_INVITATION_STATE_CONFLICT, {
    message: message ?? 'Organisation invitation is no longer pending',
    userMessage: 'This invitation has already been accepted, declined or removed.',
  });
};
