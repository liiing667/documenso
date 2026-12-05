import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '@documenso/lib/constants/teams';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getMemberRoles } from '@documenso/lib/server-only/team/get-member-roles';
import { recordTeamAccessRevocation } from '@documenso/lib/server-only/team/record-team-access-revocation';
import { buildTeamWhereQuery, isTeamRoleWithinUserHierarchy } from '@documenso/lib/utils/teams';
import { prisma } from '@documenso/prisma';
import { OrganisationGroupType, OrganisationMemberRole } from '@documenso/prisma/generated/types';

import { authenticatedProcedure } from '../trpc';
import { ZDeleteTeamGroupRequestSchema, ZDeleteTeamGroupResponseSchema } from './delete-team-group.types';

export const deleteTeamGroupRoute = authenticatedProcedure
  // .meta(deleteTeamGroupMeta)
  .input(ZDeleteTeamGroupRequestSchema)
  .output(ZDeleteTeamGroupResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { teamGroupId, teamId } = input;
    const { user } = ctx;

    ctx.logger.info({
      input: {
        teamGroupId,
        teamId,
      },
    });

    const team = await prisma.team.findFirst({
      where: buildTeamWhereQuery({
        teamId,
        userId: user.id,
        roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP['MANAGE_TEAM'],
      }),
    });

    if (!team) {
      throw new AppError(AppErrorCode.UNAUTHORIZED);
    }

    const group = await prisma.teamGroup.findFirst({
      where: {
        id: teamGroupId,
        team: {
          id: teamId,
        },
      },
      include: {
        organisationGroup: {
          include: {
            organisationGroupMembers: {
              include: {
                organisationMember: true,
              },
            },
          },
        },
      },
    });

    if (!group) {
      throw new AppError(AppErrorCode.NOT_FOUND, {
        message: 'Team group not found',
      });
    }

    // You cannot delete internal team groups. These are the system-managed
    // admin/manager/member groups that back the team's role-based access, and
    // deleting them would silently strip team members of their access.
    if (group.organisationGroup.type === OrganisationGroupType.INTERNAL_TEAM) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You are not allowed to delete internal team groups',
      });
    }

    // You cannot delete internal organisation groups.
    // The only exception is deleting the "member" organisation group which is used to allow
    // all organisation members to access a team.
    if (
      group.organisationGroup.type === OrganisationGroupType.INTERNAL_ORGANISATION &&
      group.organisationGroup.organisationRole !== OrganisationMemberRole.MEMBER
    ) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You are not allowed to delete internal organisaion groups',
      });
    }

    const { teamRole: currentUserTeamRole } = await getMemberRoles({
      teamId,
      reference: {
        type: 'User',
        id: user.id,
      },
    });

    if (!isTeamRoleWithinUserHierarchy(currentUserTeamRole, group.teamRole)) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You are not allowed to delete this team group',
      });
    }

    await prisma.teamGroup.delete({
      where: {
        id: teamGroupId,
        teamId,
      },
    });

    // Deleting the TeamGroup removes this team's role grant for every member
    // of the backing group. Re-resolve their identity and trace the resulting
    // document access after the deletion has committed.
    const affectedMembers = group.organisationGroup.organisationGroupMembers.map((organisationGroupMember) => ({
      organisationMemberId: organisationGroupMember.organisationMemberId,
      userId: organisationGroupMember.organisationMember.userId,
      beforeRole: group.teamRole,
    }));

    if (affectedMembers.length > 0) {
      try {
        await recordTeamAccessRevocation({
          teamId,
          reason: 'TEAM_GROUP_DELETED',
          actorUserId: user.id,
          members: affectedMembers,
        });
      } catch (error) {
        ctx.logger.error({ error }, 'Failed to record team access revocation trace');
      }
    }
  });
