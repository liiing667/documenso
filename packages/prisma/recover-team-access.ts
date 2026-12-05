/**
 * Traceable team-access recovery / reconciliation command.
 *
 * Re-resolves the CURRENT group identity for every member of a team (or a
 * single member), re-evaluates every historical team envelope with the shared
 * `canEditTeamDocument` authority, persists a `TeamAccessRevocationTrace`
 * row and writes the full JSON trace to `--output` (or stdout).
 *
 * Usage:
 *   npm run with:env -- npm run recover:team-access -w @documenso/prisma -- \
 *     --team-id 123 --output artifacts/team-access-recovery-123.json
 *   # single affected member (userId or OrganisationMember id):
 *   ... -- --team-id 123 --member 42
 */
import { buildTeamAccessRevocationTrace, formatTeamAccessRevocationTraceSummary } from '@documenso/lib/utils/team-access-revocation';
import { getHighestTeamRoleInGroup } from '@documenso/lib/utils/teams';
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { getDatabaseUrl } from './helper';

type ParsedArgs = {
  teamId: number;
  memberFilter: string | null;
  output: string | null;
};

const parseArgs = (argv: string[]): ParsedArgs => {
  const args = new Map<string, string>();

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg.startsWith('--')) {
      args.set(arg.slice(2), argv[index + 1] ?? '');
      index += 1;
    }
  }

  const teamId = Number(args.get('team-id'));

  if (!Number.isInteger(teamId) || teamId <= 0) {
    throw new Error('Missing or invalid --team-id <number>');
  }

  return {
    teamId,
    memberFilter: args.get('member') || null,
    output: args.get('output') || null,
  };
};

const main = async () => {
  const { teamId, memberFilter, output } = parseArgs(process.argv.slice(2));

  const prisma = new PrismaClient({
    datasourceUrl: getDatabaseUrl(),
  });

  try {
    const team = await prisma.team.findUnique({
      where: {
        id: teamId,
      },
      include: {
        teamGroups: {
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
        },
      },
    });

    if (!team) {
      throw new Error(`Team ${teamId} not found`);
    }

    // One identity per organisation member, with the highest role across all
    // of the team's groups.
    const memberById = new Map<
      string,
      {
        organisationMemberId: string;
        userId: number;
        groups: typeof team.teamGroups;
      }
    >();

    for (const teamGroup of team.teamGroups) {
      for (const membership of teamGroup.organisationGroup.organisationGroupMembers) {
        const existing = memberById.get(membership.organisationMemberId);

        if (existing) {
          existing.groups.push(teamGroup);
        } else {
          memberById.set(membership.organisationMemberId, {
            organisationMemberId: membership.organisationMemberId,
            userId: membership.organisationMember.userId,
            groups: [teamGroup],
          });
        }
      }
    }

    let members = [...memberById.values()];

    if (memberFilter) {
      members = members.filter(
        (member) =>
          member.organisationMemberId === memberFilter || String(member.userId) === memberFilter,
      );

      if (members.length === 0) {
        throw new Error(`No member matching --member ${memberFilter} in team ${teamId}`);
      }
    }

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
      traceId: `team_access_recovery_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
      teamId,
      reason: 'ACCESS_RECONCILIATION',
      actorUserId: null,
      members: members.map((member) => {
        const role = getHighestTeamRoleInGroup(member.groups);

        return {
          organisationMemberId: member.organisationMemberId,
          userId: member.userId,
          beforeRole: role,
          afterRole: role,
        };
      }),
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
        trace: trace as unknown as Prisma.InputJsonValue,
      },
    });

    const json = `${JSON.stringify(trace, null, 2)}\n`;

    if (output) {
      writeFileSync(output, json, 'utf8');
      console.error(`Recovery trace written to ${output} and persisted as ${trace.traceId}`);
    } else {
      process.stdout.write(json);
    }

    console.error(formatTeamAccessRevocationTraceSummary(trace));
  } finally {
    await prisma.$disconnect();
  }
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
