import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '@documenso/lib/constants/teams';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getMemberRoles } from '@documenso/lib/server-only/team/get-member-roles';
import { recordTeamAccessRevocation } from '@documenso/lib/server-only/team/record-team-access-revocation';
import { buildTeamWhereQuery, isTeamRoleWithinUserHierarchy } from '@documenso/lib/utils/teams';
import { prisma } from '@documenso/prisma';
import { OrganisationGroupType } from '@documenso/prisma/generated/types';

import { authenticatedProcedure } from '../trpc';
import { ZUpdateTeamGroupRequestSchema, ZUpdateTeamGroupResponseSchema } from './update-team-group.types';

export const updateTeamGroupRoute = authenticatedProcedure
  // .meta(updateTeamGroupMeta)
  .input(ZUpdateTeamGroupRequestSchema)
  .output(ZUpdateTeamGroupResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { id, data } = input;
    const { user } = ctx;

    ctx.logger.info({
      input: {
        id,
        data: {
          teamRole: data.teamRole,
        },
      },
    });

    const teamGroup = await prisma.teamGroup.findFirst({
      where: {
        id,
        team: buildTeamWhereQuery({
          teamId: undefined,
          userId: user.id,
          roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP['MANAGE_TEAM'],
        }),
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

    if (!teamGroup) {
      throw new AppError(AppErrorCode.NOT_FOUND, {
        message: 'Team group not found',
      });
    }

    if (
      teamGroup.organisationGroup.type === OrganisationGroupType.INTERNAL_ORGANISATION ||
      teamGroup.organisationGroup.type === OrganisationGroupType.INTERNAL_TEAM
    ) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You are not allowed to update internal groups',
      });
    }

    const { teamRole: currentUserTeamRole } = await getMemberRoles({
      teamId: teamGroup.teamId,
      reference: {
        type: 'User',
        id: user.id,
      },
    });

    if (!isTeamRoleWithinUserHierarchy(currentUserTeamRole, teamGroup.teamRole)) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You are not allowed to update this team group',
      });
    }

    if (!isTeamRoleWithinUserHierarchy(currentUserTeamRole, data.teamRole)) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You are not allowed to set a team role higher than your own',
      });
    }

    const previousTeamRole = teamGroup.teamRole;

    await prisma.teamGroup.update({
      where: {
        id,
      },
      data: {
        teamRole: data.teamRole,
      },
    });

    // Changing a group's team role moves every member of the backing
    // organisation group; invalidate their derived identity and re-evaluate
    // their historical documents in one trace.
    const affectedMembers = teamGroup.organisationGroup.organisationGroupMembers.map((organisationGroupMember) => ({
      organisationMemberId: organisationGroupMember.organisationMemberId,
      userId: organisationGroupMember.organisationMember.userId,
      beforeRole: previousTeamRole,
    }));

    if (affectedMembers.length > 0) {
      try {
        await recordTeamAccessRevocation({
          teamId: teamGroup.teamId,
          reason: 'TEAM_GROUP_ROLE_UPDATED',
          actorUserId: user.id,
          members: affectedMembers,
        });
      } catch (error) {
        ctx.logger.error({ error }, 'Failed to record team access revocation trace');
      }
    }
  });
