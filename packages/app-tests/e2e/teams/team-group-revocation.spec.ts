import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import type { TeamAccessRevocationTrace } from '@documenso/lib/utils/team-access-revocation';
import { prisma } from '@documenso/prisma';
import { seedBlankDocument } from '@documenso/prisma/seed/documents';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';
import { DocumentVisibility, TeamMemberRole } from '@prisma/client';

import { apiSignin } from '../fixtures/authentication';
import { openDropdownMenu } from '../fixtures/generic';

const webappUrl = NEXT_PUBLIC_WEBAPP_URL();

const getLatestRevocationTrace = async (teamId: number, reason: string) => {
  const row = await prisma.teamAccessRevocationTrace.findFirst({
    where: {
      teamId,
      reason,
    },
    orderBy: {
      createdAt: 'desc',
    },
  });

  return (row?.trace ?? null) as TeamAccessRevocationTrace | null;
};

test('[TEAMS]: role downgrade revokes the document Edit entry in a second window', async ({ page, browser }) => {
  const { user: owner, team } = await seedUser({ name: 'Revocation Owner', inheritMembers: false });

  const member = await seedTeamMember({
    teamId: team.id,
    name: 'Revocation Member',
    role: TeamMemberRole.ADMIN,
  });

  const documentTitle = `[TEST] Revocation admin-visibility doc ${Date.now()}`;

  const envelope = await seedBlankDocument(owner, team.id, {
    internalVersion: 2,
    createDocumentOptions: {
      title: documentTitle,
      visibility: DocumentVisibility.ADMIN,
    },
  });

  // Window 1: the team owner opens the members settings page.
  await apiSignin({
    page,
    email: owner.email,
    redirectPath: `/t/${team.url}/settings/members`,
  });

  // Window 2: the affected member is signed in with a separate browser context
  // and opens the historical ADMIN-visibility document while still an ADMIN.
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();

  await apiSignin({
    page: memberPage,
    email: member.email,
    redirectPath: `/t/${team.url}/documents/${envelope.id}`,
  });

  const memberEditEntry = memberPage.getByRole('link', { name: 'Edit' });
  await expect(memberEditEntry).toBeVisible({ timeout: 30_000 });

  // The owner changes the member's role once through the team members UI.
  const memberRow = page.getByRole('row').filter({ hasText: member.email });
  await expect(memberRow).toBeVisible();

  await openDropdownMenu(page, memberRow.getByRole('button').last());
  await page.getByRole('menuitem', { name: 'Update role' }).click();

  const roleDialog = page.getByRole('dialog');
  await expect(roleDialog).toBeVisible();

  await roleDialog.locator('button[role="combobox"]').click();
  await page.getByRole('option', { name: 'Team Member' }).click();
  await roleDialog.getByRole('button', { name: 'Update' }).click();

  await expect(page.getByText(`You have updated ${member.name}.`).first()).toBeVisible({ timeout: 15_000 });

  // Reload the team page so the role shown by the list is read back from the
  // committed database state.
  await page.reload();
  const updatedMemberRow = page.getByRole('row').filter({ hasText: member.email });
  await expect(updatedMemberRow).toBeVisible();
  await expect(updatedMemberRow).toContainText('Team Member');

  // The owner reopens the same document from the team documents page and keeps
  // the Edit entry (owner / ADMIN authority unchanged).
  await page.goto(`${webappUrl}/t/${team.url}/documents`);
  await page.getByRole('link', { name: documentTitle }).first().click();
  await expect(page.getByRole('link', { name: 'Edit' }).first()).toBeVisible({ timeout: 30_000 });

  // The second window reopens the same document after the downgrade. A MEMBER
  // cannot access an ADMIN-visibility historical document anymore: the view
  // query fails and the Edit entry / editor route are refused.
  await memberPage.goto(`${webappUrl}/t/${team.url}/documents/${envelope.id}`);
  await expect(memberPage.getByText('Not found').first()).toBeVisible({ timeout: 30_000 });
  await expect(memberPage.getByRole('link', { name: 'Edit' })).toHaveCount(0);

  await memberPage.goto(`${webappUrl}/t/${team.url}/documents/${envelope.id}/edit`);
  await expect(memberPage.getByText('Not found').first()).toBeVisible({ timeout: 30_000 });

  // The revocation persists a traceable recovery result with the post-change
  // identity and the per-document decision.
  const trace = await getLatestRevocationTrace(team.id, 'MEMBER_ROLE_UPDATED');
  expect(trace).not.toBeNull();
  expect(trace?.members).toHaveLength(1);
  expect(trace?.members[0]?.beforeRole).toBe(TeamMemberRole.ADMIN);
  expect(trace?.members[0]?.afterRole).toBe(TeamMemberRole.MEMBER);

  const documentTrace = trace?.members[0]?.documents.find((document) => document.envelopeId === envelope.id);
  expect(documentTrace?.decision).toBe('DENY');
  expect(documentTrace?.reason).toBe('team-role-visibility');

  await memberContext.close();
});

test('[TEAMS]: member removal cuts document access and writes a removal trace', async ({ page, browser }) => {
  const { user: owner, team } = await seedUser({ name: 'Removal Owner', inheritMembers: false });

  const member = await seedTeamMember({
    teamId: team.id,
    name: 'Removal Member',
    role: TeamMemberRole.MEMBER,
  });

  const documentTitle = `[TEST] Removal team-wide doc ${Date.now()}`;

  const envelope = await seedBlankDocument(owner, team.id, {
    internalVersion: 2,
    createDocumentOptions: {
      title: documentTitle,
      visibility: DocumentVisibility.EVERYONE,
    },
  });

  await apiSignin({
    page,
    email: owner.email,
    redirectPath: `/t/${team.url}/settings/members`,
  });

  const memberRow = page.getByRole('row').filter({ hasText: member.email });
  await expect(memberRow).toBeVisible();

  await openDropdownMenu(page, memberRow.getByRole('button').last());
  await page.getByRole('menuitem', { name: 'Remove' }).click();

  const removeDialog = page.getByRole('dialog');
  await expect(removeDialog).toBeVisible();
  await removeDialog.getByRole('button', { name: 'Remove' }).click();

  await expect(page.getByText('You have successfully removed this user from the team.').first()).toBeVisible({
    timeout: 15_000,
  });

  // Second browser window: the removed member reopens the team-wide document.
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();

  await apiSignin({
    page: memberPage,
    email: member.email,
    redirectPath: `/t/${team.url}/documents/${envelope.id}`,
  });

  await expect(memberPage.getByText('Not found').first()).toBeVisible({ timeout: 30_000 });
  await expect(memberPage.getByRole('link', { name: 'Edit' })).toHaveCount(0);

  const trace = await getLatestRevocationTrace(team.id, 'MEMBER_REMOVED');
  expect(trace).not.toBeNull();
  expect(trace?.members[0]?.afterRole).toBeNull();
  expect(trace?.members[0]?.documents[0]?.decision).toBe('DENY');
  expect(trace?.members[0]?.documents[0]?.reason).toBe('no-team-grant');

  await memberContext.close();
});
