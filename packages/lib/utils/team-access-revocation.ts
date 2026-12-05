import type { DocumentVisibility, TeamMemberRole } from '@prisma/client';

import { canEditTeamDocument } from './teams';

export type TeamAccessRevocationReason =
  | 'MEMBER_ROLE_UPDATED'
  | 'MEMBER_REMOVED'
  | 'TEAM_GROUP_ROLE_UPDATED'
  | 'TEAM_GROUP_DELETED'
  | 'ACCESS_RECONCILIATION';

export type TeamAccessDecision = 'ALLOW_EDIT' | 'DENY';

export type TeamAccessDecisionReason =
  | 'document-owner'
  | 'team-role-visibility'
  | 'no-team-grant';

export type TeamAccessDocumentSnapshot = {
  envelopeId: string;
  secondaryId: string | null;
  title: string | null;
  visibility: DocumentVisibility;
  ownerUserId: number;
};

export type TeamAccessMemberIdentity = {
  organisationMemberId: string;
  userId: number;
  /**
   * Highest team role the member held before the revocation mutation.
   * `null` when the member had no team group grant.
   */
  beforeRole: TeamMemberRole | null;
  /**
   * Highest team role resolved from the committed group membership AFTER the
   * mutation. `null` means the member no longer has any team group grant.
   */
  afterRole: TeamMemberRole | null;
};

export type TeamAccessDocumentTrace = TeamAccessDocumentSnapshot & {
  decision: TeamAccessDecision;
  reason: TeamAccessDecisionReason;
};

export type TeamAccessMemberTrace = TeamAccessMemberIdentity & {
  documents: TeamAccessDocumentTrace[];
  summary: {
    totalDocuments: number;
    allowEdit: number;
    deny: number;
    ownerRetained: number;
  };
};

export type TeamAccessRevocationTrace = {
  traceId: string;
  tracedAt: string;
  teamId: number;
  reason: TeamAccessRevocationReason;
  actorUserId: number | null;
  /**
   * The three identity layers that were invalidated together by the mutation.
   * The checks below are re-run against the committed state, so the trace is
   * the recoverable proof that no stale group identity survives.
   */
  invalidatedLayers: {
    groupMembership: true;
    explicitRoleGrants: true;
    documentPermissionChecks: number;
  };
  members: TeamAccessMemberTrace[];
};

export type BuildTeamAccessRevocationTraceOptions = {
  traceId: string;
  tracedAt?: Date;
  teamId: number;
  reason: TeamAccessRevocationReason;
  actorUserId: number | null;
  members: TeamAccessMemberIdentity[];
  documents: TeamAccessDocumentSnapshot[];
};

/**
 * Re-evaluate every historical team document for each affected member using
 * the POST-revocation identity.
 *
 * This is the traceable recovery result: it never reads a cached role, it
 * applies the same `canEditTeamDocument` authority used by the editor entry
 * and the editor guard, and it records why each document is allowed or denied.
 */
export const buildTeamAccessRevocationTrace = ({
  traceId,
  tracedAt = new Date(),
  teamId,
  reason,
  actorUserId,
  members,
  documents,
}: BuildTeamAccessRevocationTraceOptions): TeamAccessRevocationTrace => {
  const memberTraces = members.map((member) => {
    const documentTraces: TeamAccessDocumentTrace[] = documents.map((document) => {
      const isOwner = document.ownerUserId === member.userId;

      if (isOwner) {
        return {
          ...document,
          decision: 'ALLOW_EDIT',
          reason: 'document-owner',
        };
      }

      if (!member.afterRole) {
        return {
          ...document,
          decision: 'DENY',
          reason: 'no-team-grant',
        };
      }

      const canEdit = canEditTeamDocument(member.afterRole, document.visibility, false);

      return {
        ...document,
        decision: canEdit ? 'ALLOW_EDIT' : 'DENY',
        reason: 'team-role-visibility',
      };
    });

    const allowEdit = documentTraces.filter((document) => document.decision === 'ALLOW_EDIT').length;
    const ownerRetained = documentTraces.filter((document) => document.reason === 'document-owner').length;

    return {
      ...member,
      documents: documentTraces,
      summary: {
        totalDocuments: documentTraces.length,
        allowEdit,
        deny: documentTraces.length - allowEdit,
        ownerRetained,
      },
    };
  });

  return {
    traceId,
    tracedAt: tracedAt.toISOString(),
    teamId,
    reason,
    actorUserId,
    invalidatedLayers: {
      groupMembership: true,
      explicitRoleGrants: true,
      documentPermissionChecks: memberTraces.reduce((count, member) => count + member.documents.length, 0),
    },
    members: memberTraces,
  };
};

/**
 * Compact one-line summary used in server logs and CLI output.
 */
export const formatTeamAccessRevocationTraceSummary = (trace: TeamAccessRevocationTrace) => {
  const memberSummaries = trace.members.map((member) => {
    const roleChange = `${member.beforeRole ?? 'NONE'} -> ${member.afterRole ?? 'NONE'}`;

    return [
      `user=${member.userId}`,
      `role=${roleChange}`,
      `docs=${member.summary.allowEdit}/${member.summary.totalDocuments}`,
      `denied=${member.summary.deny}`,
    ].join(' ');
  });

  return [
    `team=${trace.teamId} reason=${trace.reason} trace=${trace.traceId}`,
    ...memberSummaries,
  ].join('\n');
};
