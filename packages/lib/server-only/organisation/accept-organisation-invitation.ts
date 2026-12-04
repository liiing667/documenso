import {
  assertMemberCountWithinCap,
  syncMemberCountWithStripeSeatPlan,
} from '@documenso/ee/server-only/stripe/update-subscription-item-quantity';
import { prisma } from '@documenso/prisma';
import type { OrganisationGroup, OrganisationMemberRole, Prisma } from '@prisma/client';
import { OrganisationGroupType, OrganisationMemberInviteStatus, SubscriptionStatus } from '@prisma/client';

import { IS_BILLING_ENABLED } from '../../constants/app';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { jobs } from '../../jobs/client';
import { generateDatabaseId } from '../../universal/id';
import { findUserByProvidedEmail } from '../user/find-user-by-provided-email';
import {
  claimPendingOrganisationMemberInvite,
  throwOrganisationInvitationStateConflict,
} from './organisation-member-invite-lifecycle';

export type AcceptOrganisationInvitationOptions = {
  token: string;
  /**
   * The invitation version the caller loaded. When provided it must match
   * the current row version; the server-side claim is always versioned
   * regardless so concurrent accept/decline/revoke cannot diverge.
   */
  version?: number;
};

export const acceptOrganisationInvitation = async ({ token, version }: AcceptOrganisationInvitationOptions) => {
  const organisationMemberInvite = await prisma.organisationMemberInvite.findUnique({
    where: {
      token,
    },
    include: {
      organisation: {
        include: {
          groups: true,
          organisationClaim: true,
          subscription: true,
          members: {
            select: {
              id: true,
            },
          },
        },
      },
    },
  });

  if (!organisationMemberInvite) {
    throw new AppError(AppErrorCode.NOT_FOUND);
  }

  // Accept is idempotent: a replay of a successful accept resolves without
  // creating a second membership.
  if (organisationMemberInvite.status === OrganisationMemberInviteStatus.ACCEPTED) {
    return;
  }

  // A declined invitation is terminal. The activation page normally renders
  // the AlreadyDeclined state from its loader; reaching here means a stale
  // inbox/tab request raced the decline, so report the conflict and let the
  // client reload the authoritative state.
  if (organisationMemberInvite.status === OrganisationMemberInviteStatus.DECLINED) {
    throwOrganisationInvitationStateConflict('Cannot accept a declined organisation invitation');
  }

  const user = await findUserByProvidedEmail({ email: organisationMemberInvite.email });

  if (!user) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'User must exist to accept an organisation invitation',
    });
  }

  const { organisation } = organisationMemberInvite;

  const isUserPartOfOrganisation = await prisma.organisationMember.findFirst({
    where: {
      userId: user.id,
      organisationId: organisation.id,
    },
  });

  if (isUserPartOfOrganisation) {
    // The invited user is already a member (for example added through another
    // path while the invite was pending). Close the invitation as accepted so
    // the member list and invitation record agree instead of leaving a
    // Pending invite that can be accepted repeatedly.
    await prisma.$transaction((tx) =>
      claimPendingOrganisationMemberInvite(tx, {
        id: organisationMemberInvite.id,
        version: organisationMemberInvite.version,
        nextStatus: OrganisationMemberInviteStatus.ACCEPTED,
      }),
    );
    return;
  }

  const newMemberCount = organisation.members.length + 1;

  // Billing occurs when a user accepts an invite.
  // Assert that the new member count is within the cap and sync the seat plan with Stripe.
  if (IS_BILLING_ENABLED()) {
    const { subscription, organisationClaim } = organisation;

    // A canceled subscription cannot have its seat quantity updated in Stripe,
    // and an organisation with lapsed billing should not gain new members.
    // Throw a deliberate error so the invite page can render an accurate
    // message instead of an opaque Stripe failure.
    if (subscription && subscription.status === SubscriptionStatus.INACTIVE) {
      throw new AppError('SUBSCRIPTION_INACTIVE', {
        message: 'The organisation subscription is inactive',
      });
    }

    // Organisations can exist without a subscription (e.g. after being
    // downgraded to the free plan). The claim cap remains authoritative in
    // that case, surfacing LIMIT_EXCEEDED instead of an opaque "subscription
    // not found" error.
    await assertMemberCountWithinCap(subscription, organisationClaim, newMemberCount);

    if (subscription) {
      await syncMemberCountWithStripeSeatPlan(subscription, organisationClaim, newMemberCount, 'grow');
    }
  }

  let hasCreatedMember = false;

  // Claim the invitation and create the membership in one transaction so the
  // member list and invitation record can never disagree. The conditional
  // versioned claim is the shared gate with decline/revoke: exactly one
  // terminal transition wins under concurrency.
  await prisma.$transaction(async (tx) => {
    const currentInvite = await tx.organisationMemberInvite.findUnique({
      where: {
        id: organisationMemberInvite.id,
      },
    });

    if (!currentInvite || currentInvite.status !== OrganisationMemberInviteStatus.PENDING) {
      throwOrganisationInvitationStateConflict('Organisation invitation is no longer pending');
    }

    if (version !== undefined && version !== currentInvite.version) {
      throwOrganisationInvitationStateConflict('Stale organisation invitation version supplied to accept');
    }

    const claimed = await claimPendingOrganisationMemberInvite(tx, {
      id: currentInvite.id,
      version: currentInvite.version,
      nextStatus: OrganisationMemberInviteStatus.ACCEPTED,
    });

    if (!claimed) {
      throwOrganisationInvitationStateConflict('Organisation invitation was transitioned concurrently');
    }

    const existingMember = await tx.organisationMember.findFirst({
      where: {
        userId: user.id,
        organisationId: organisation.id,
      },
      select: {
        id: true,
      },
    });

    if (existingMember) {
      return;
    }

    await addUserToOrganisation({
      userId: user.id,
      organisationId: organisation.id,
      organisationGroups: organisation.groups,
      // Role is taken from the exact invitation version that was claimed,
      // not from any stale client-provided value.
      organisationMemberRole: currentInvite.organisationRole,
      bypassEmail: true,
      client: tx,
    });

    hasCreatedMember = true;
  });

  if (hasCreatedMember) {
    await jobs.triggerJob({
      name: 'send.organisation-member-joined.email',
      payload: {
        organisationId: organisation.id,
        memberUserId: user.id,
      },
    });
  }
};

export const addUserToOrganisation = async ({
  userId,
  organisationId,
  organisationGroups,
  organisationMemberRole,
  bypassEmail = false,
  client,
}: {
  userId: number;
  organisationId: string;
  organisationGroups: OrganisationGroup[];
  organisationMemberRole: OrganisationMemberRole;
  bypassEmail?: boolean;
  /**
   * Transaction client when the membership is created inside a larger
   * versioned invitation transition. Defaults to the global Prisma client.
   */
  client?: Prisma.TransactionClient | typeof prisma;
}) => {
  const organisationGroupToUse = organisationGroups.find(
    (group) =>
      group.type === OrganisationGroupType.INTERNAL_ORGANISATION && group.organisationRole === organisationMemberRole,
  );

  if (!organisationGroupToUse) {
    throw new AppError(AppErrorCode.UNKNOWN_ERROR, {
      message: 'Organisation group not found',
    });
  }

  const db = client ?? prisma;

  await db.organisationMember.create({
    data: {
      id: generateDatabaseId('member'),
      userId,
      organisationId,
      organisationGroupMembers: {
        create: {
          id: generateDatabaseId('group_member'),
          groupId: organisationGroupToUse.id,
        },
      },
    },
  });

  if (!bypassEmail) {
    await jobs.triggerJob({
      name: 'send.organisation-member-joined.email',
      payload: {
        organisationId,
        memberUserId: userId,
      },
    });
  }
};
