import { DocumentVisibility, TeamMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { canEditTeamDocument, getHighestTeamRoleInGroup } from './teams';

describe('canEditTeamDocument', () => {
  it('always allows the document owner regardless of the current team role or visibility', () => {
    expect(canEditTeamDocument(TeamMemberRole.MEMBER, DocumentVisibility.ADMIN, true)).toBe(true);
    expect(canEditTeamDocument(null, DocumentVisibility.ADMIN, true)).toBe(true);
    expect(canEditTeamDocument(undefined, DocumentVisibility.MANAGER_AND_ABOVE, true)).toBe(true);
  });

  it('allows ADMIN to edit every team visibility', () => {
    expect(canEditTeamDocument(TeamMemberRole.ADMIN, DocumentVisibility.ADMIN)).toBe(true);
    expect(canEditTeamDocument(TeamMemberRole.ADMIN, DocumentVisibility.MANAGER_AND_ABOVE)).toBe(true);
    expect(canEditTeamDocument(TeamMemberRole.ADMIN, DocumentVisibility.EVERYONE)).toBe(true);
  });

  it('allows MANAGER to edit MANAGER_AND_ABOVE and EVERYONE documents only', () => {
    expect(canEditTeamDocument(TeamMemberRole.MANAGER, DocumentVisibility.ADMIN)).toBe(false);
    expect(canEditTeamDocument(TeamMemberRole.MANAGER, DocumentVisibility.MANAGER_AND_ABOVE)).toBe(true);
    expect(canEditTeamDocument(TeamMemberRole.MANAGER, DocumentVisibility.EVERYONE)).toBe(true);
  });

  it('allows MEMBER to edit EVERYONE documents only', () => {
    expect(canEditTeamDocument(TeamMemberRole.MEMBER, DocumentVisibility.ADMIN)).toBe(false);
    expect(canEditTeamDocument(TeamMemberRole.MEMBER, DocumentVisibility.MANAGER_AND_ABOVE)).toBe(false);
    expect(canEditTeamDocument(TeamMemberRole.MEMBER, DocumentVisibility.EVERYONE)).toBe(true);
  });

  it('denies a revoked identity with no current team role', () => {
    expect(canEditTeamDocument(null, DocumentVisibility.EVERYONE)).toBe(false);
    expect(canEditTeamDocument(undefined, DocumentVisibility.EVERYONE)).toBe(false);
  });
});

describe('getHighestTeamRoleInGroup', () => {
  it('returns the highest grant when several groups are present', () => {
    const groups = [
      { teamRole: TeamMemberRole.MEMBER },
      { teamRole: TeamMemberRole.ADMIN },
      { teamRole: TeamMemberRole.MANAGER },
    ] as Parameters<typeof getHighestTeamRoleInGroup>[0];

    expect(getHighestTeamRoleInGroup(groups)).toBe(TeamMemberRole.ADMIN);
  });

  it('does not let a stale lower-priority group mask a remaining higher grant', () => {
    const groups = [
      // A stale cached MEMBER group row must not downgrade the live ADMIN grant.
      { teamRole: TeamMemberRole.MEMBER },
      { teamRole: TeamMemberRole.ADMIN },
    ] as Parameters<typeof getHighestTeamRoleInGroup>[0];

    expect(getHighestTeamRoleInGroup(groups)).toBe(TeamMemberRole.ADMIN);
  });

  it('falls back to the lowest role when there are no grants', () => {
    expect(getHighestTeamRoleInGroup([])).toBe(TeamMemberRole.MEMBER);
  });
});
