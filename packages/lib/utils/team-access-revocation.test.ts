import { DocumentVisibility, TeamMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { buildTeamAccessRevocationTrace } from './team-access-revocation';

const documents = [
  {
    envelopeId: 'env-admin-visibility',
    secondaryId: '101',
    title: 'Admin-only historical doc',
    visibility: DocumentVisibility.ADMIN,
    ownerUserId: 1,
  },
  {
    envelopeId: 'env-manager-visibility',
    secondaryId: '102',
    title: 'Manager doc',
    visibility: DocumentVisibility.MANAGER_AND_ABOVE,
    ownerUserId: 1,
  },
  {
    envelopeId: 'env-everyone',
    secondaryId: '103',
    title: 'Team-wide doc',
    visibility: DocumentVisibility.EVERYONE,
    ownerUserId: 1,
  },
  {
    envelopeId: 'env-owned-by-target',
    secondaryId: '104',
    title: 'Authored by the affected member',
    visibility: DocumentVisibility.ADMIN,
    ownerUserId: 42,
  },
];

describe('buildTeamAccessRevocationTrace', () => {
  it('re-evaluates document permissions after an ADMIN to MEMBER role downgrade', () => {
    const trace = buildTeamAccessRevocationTrace({
      traceId: 'trace-role-change',
      tracedAt: new Date('2026-12-05T07:00:00.000Z'),
      teamId: 7,
      reason: 'MEMBER_ROLE_UPDATED',
      actorUserId: 1,
      members: [
        {
          organisationMemberId: 'om-42',
          userId: 42,
          beforeRole: TeamMemberRole.ADMIN,
          afterRole: TeamMemberRole.MEMBER,
        },
      ],
      documents,
    });

    const memberTrace = trace.members[0];

    const decisions = Object.fromEntries(memberTrace.documents.map((doc) => [doc.envelopeId, doc]));

    expect(decisions['env-admin-visibility'].decision).toBe('DENY');
    expect(decisions['env-admin-visibility'].reason).toBe('team-role-visibility');
    expect(decisions['env-manager-visibility'].decision).toBe('DENY');
    expect(decisions['env-everyone'].decision).toBe('ALLOW_EDIT');
    // The member authored this document; the owner branch retains edit access.
    expect(decisions['env-owned-by-target'].decision).toBe('ALLOW_EDIT');
    expect(decisions['env-owned-by-target'].reason).toBe('document-owner');

    expect(memberTrace.summary).toMatchObject({
      totalDocuments: 4,
      allowEdit: 2,
      deny: 2,
      ownerRetained: 1,
    });
    expect(trace.invalidatedLayers.documentPermissionChecks).toBe(4);
    expect(trace.tracedAt).toBe('2026-12-05T07:00:00.000Z');
  });

  it('denies every non-owned document after the member is removed from all groups', () => {
    const trace = buildTeamAccessRevocationTrace({
      traceId: 'trace-removal',
      teamId: 7,
      reason: 'MEMBER_REMOVED',
      actorUserId: 1,
      members: [
        {
          organisationMemberId: 'om-42',
          userId: 42,
          beforeRole: TeamMemberRole.MEMBER,
          afterRole: null,
        },
      ],
      documents: documents.filter((document) => document.ownerUserId !== 42),
    });

    const memberTrace = trace.members[0];

    expect(memberTrace.documents.every((document) => document.decision === 'DENY')).toBe(true);
    expect(memberTrace.documents.every((document) => document.reason === 'no-team-grant')).toBe(true);
    expect(memberTrace.summary.allowEdit).toBe(0);
    expect(memberTrace.summary.deny).toBe(3);
  });

  it('traces multiple affected members independently for a group role change', () => {
    const trace = buildTeamAccessRevocationTrace({
      traceId: 'trace-group',
      teamId: 7,
      reason: 'TEAM_GROUP_ROLE_UPDATED',
      actorUserId: 1,
      members: [
        {
          organisationMemberId: 'om-42',
          userId: 42,
          beforeRole: TeamMemberRole.MANAGER,
          afterRole: TeamMemberRole.MEMBER,
        },
        {
          organisationMemberId: 'om-43',
          userId: 43,
          beforeRole: TeamMemberRole.MANAGER,
          afterRole: TeamMemberRole.MANAGER,
        },
      ],
      documents,
    });

    expect(trace.members).toHaveLength(2);
    expect(trace.invalidatedLayers.documentPermissionChecks).toBe(8);

    const [downgraded, unchanged] = trace.members;

    expect(downgraded.documents.find((doc) => doc.envelopeId === 'env-manager-visibility')?.decision).toBe('DENY');
    expect(unchanged.documents.find((doc) => doc.envelopeId === 'env-manager-visibility')?.decision).toBe('ALLOW_EDIT');
  });
});
