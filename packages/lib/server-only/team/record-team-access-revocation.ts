import { prisma } from '@documenso/prisma';
import type { TeamMemberRole } from '@documenso/prisma/generated/types';
import type { Prisma } from '@prisma/client';

import { prefixedId } from '../../universal/id';
import { logger } from '../../utils/logger';
import { getHighestTeamRoleInGroup } from '../../utils/teams';
import {
  buildTeamAccessRevocationTrace,
  formatTeamAccessRevocationTraceSummary,
  type TeamAccessMemberIdentity,
  type TeamAccessRevocationReason,
  type TeamAccessRevocationTrace,
} from '../../utils/team-access-revocation';

export type RecordTeamAccessRevocationMember = {
  organisationMemberId: string;
  userId: number;
  beforeRole: TeamMemberRole | null;
};

export type RecordTeamAccessRevocationOptions = {
  teamId: number;
  reason: TeamAccessRevocationReason;
  actorUserId: number | null;
  members: RecordTeamAccessRevocationMember[];
};

/**
 * Coherent post-revocation invalidation + traceable recovery result.
 *
 * Called AFTER the group membership / role mutation has committed. It re-reads
 * the affected members' current team groups (never the pre-mutation identity),
 * re-evaluates every historical envelope in the team with the shared
 * `canEditTeamDocument` authority, and persists the full trace so the recovery
 * result is auditable. The returned trace is also written to the server log.
 */
export const recordTeamAccessRevocation = async ({
  teamId,
  reason,
  actorUserId,
  members,
}: RecordTeamAccessRevocationOptions): Promise<TeamAccessRevocationTrace> => {
  const memberIdentities: TeamAccessMemberIdentity[] = await Promise.all(
    members.map(async (member) => {
      const team = await prisma.team.findFirst({
        where: {
          id: teamId,
          teamGroups: {
            some: {
              organisationGroup: {
                organisationGroupMembers: {
                  some: {
                    organisationMemberId: member.organisationMemberId,
                  },
                },
              },
            },
          },
        },
        include: {
          teamGroups: true,
        },
      });

      const afterRole = team && team.teamGroups.length > 0 ? getHighestTeamRoleInGroup(team.teamGroups) : null;

      return {
        organisationMemberId: member.organisationMemberId,
        userId: member.userId,
        beforeRole: member.beforeRole,
        afterRole,
      };
    }),
  );

  const envelopes = await prisma.envelope.findMany({
    where: {
      teamId,
    },
    select: {
      id: true,
      secondaryId: true,
      title: true,
      visibility: true,
      userId: true,
    },
  });

  const trace = buildTeamAccessRevocationTrace({
    traceId: prefixedId('team_access_revocation'),
    teamId,
    reason,
    actorUserId,
    members: memberIdentities,
    documents: envelopes.map((envelope) => ({
      envelopeId: envelope.id,
      secondaryId: envelope.secondaryId,
      title: envelope.title,
      visibility: envelope.visibility,
      ownerUserId: envelope.userId,
    })),
  });

  await prisma.teamAccessRevocationTrace.create({
    data: {
      id: trace.traceId,
      teamId: trace.teamId,
      reason: trace.reason,
      actorUserId: trace.actorUserId,
      targetUserIds: trace.members.map((member) => member.userId),
      trace: trace as Prisma.InputJsonValue,
    },
  });

  logger.info(
    {
      event: 'team_access_revocation_recorded',
      teamId,
      reason,
      traceId: trace.traceId,
      affectedMembers: trace.members.length,
      documentChecks: trace.invalidatedLayers.documentPermissionChecks,
    },
    `Team access revocation trace\n${formatTeamAccessRevocationTraceSummary(trace)}`,
  );

  return trace;
};
