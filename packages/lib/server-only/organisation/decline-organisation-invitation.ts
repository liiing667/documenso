import { prisma } from '@documenso/prisma';
import { OrganisationMemberInviteStatus } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import {
  claimPendingOrganisationMemberInvite,
  throwOrganisationInvitationStateConflict,
} from './organisation-member-invite-lifecycle';

export type DeclineOrganisationInvitationOptions = {
  token: string;
  /**
   * The invitation version the caller loaded. When provided it must match
   * the current row version; the server-side claim is always versioned.
   */
  version?: number;
};

/**
 * Decline an organisation invitation.
 *
 * Uses the same versioned conditional claim as accept, so a decline can
 * never overwrite a concurrent accepted invitation (which would otherwise
 * leave the member list and the invitation record showing different
 * outcomes). Replaying a decline against an already DECLINED invite is
 * idempotent; declining an ACCEPTED invite is a state conflict.
 */
export const declineOrganisationInvitation = async ({
  token,
  version,
}: DeclineOrganisationInvitationOptions): Promise<void> => {
  const organisationMemberInvite = await prisma.organisationMemberInvite.findUnique({
    where: {
      token,
    },
    select: {
      id: true,
      status: true,
      version: true,
    },
  });

  if (!organisationMemberInvite) {
    throw new AppError(AppErrorCode.NOT_FOUND);
  }

  if (organisationMemberInvite.status === OrganisationMemberInviteStatus.DECLINED) {
    return;
  }

  if (organisationMemberInvite.status === OrganisationMemberInviteStatus.ACCEPTED) {
    throwOrganisationInvitationStateConflict('Cannot decline an organisation invitation that has been accepted');
  }

  if (version !== undefined && version !== organisationMemberInvite.version) {
    throwOrganisationInvitationStateConflict('Stale organisation invitation version supplied to decline');
  }

  const claimed = await prisma.$transaction(async (tx) =>
    claimPendingOrganisationMemberInvite(tx, {
      id: organisationMemberInvite.id,
      version: organisationMemberInvite.version,
      nextStatus: OrganisationMemberInviteStatus.DECLINED,
    }),
  );

  if (claimed) {
    return;
  }

  // The conditional claim lost a race. A concurrent decline is an
  // idempotent success; anything else (accept/revoke) is a conflict that
  // the caller resolves by reloading the invitation.
  const currentInvite = await prisma.organisationMemberInvite.findUnique({
    where: {
      id: organisationMemberInvite.id,
    },
    select: {
      status: true,
    },
  });

  if (currentInvite?.status === OrganisationMemberInviteStatus.DECLINED) {
    return;
  }

  throwOrganisationInvitationStateConflict('Organisation invitation was transitioned concurrently');
};
