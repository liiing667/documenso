import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { hashSync } from '@documenso/lib/server-only/auth/hash';
import { generateDatabaseId, nanoid } from '@documenso/lib/universal/id';
import { prisma } from '@documenso/prisma';
import { seedOrganisationMembers } from '@documenso/prisma/seed/organisations';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { OrganisationMemberInviteStatus, OrganisationMemberRole } from '@prisma/client';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();

/**
 * Calls a tRPC mutation directly with the cookies of whoever is signed in on
 * the page context. Used for the concurrency cases where two transitions are
 * fired at once and the UI cannot drive that interleaving.
 */
const trpcMutation = async (
  page: Page,
  procedure: string,
  input: Record<string, unknown>,
) => {
  return await page.request.post(`${WEBAPP_BASE_URL}/api/trpc/${procedure}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ json: input }),
  });
};

const createVerifiedUser = async (email: string, name: string) => {
  return await prisma.user.create({
    data: {
      name,
      email: email.toLowerCase(),
      password: hashSync('password'),
      emailVerified: new Date(),
    },
  });
};

const createInvite = async (organisationId: string, email: string, role: OrganisationMemberRole) => {
  return await prisma.organisationMemberInvite.create({
    data: {
      id: generateDatabaseId('member_invite'),
      email,
      token: nanoid(32),
      organisationId,
      organisationRole: role,
    },
  });
};

const getInternalRoleForUser = async (userId: number, organisationId: string) => {
  const member = await prisma.organisationMember.findFirst({
    where: { userId, organisationId },
    include: {
      organisationGroupMembers: {
        include: { group: true },
      },
    },
  });

  if (!member) {
    return null;
  }

  const internalRoles = member.organisationGroupMembers
    .map(({ group }) => group.organisationRole)
    .filter((role) => role !== undefined);

  return internalRoles;
};

/**
 * Opens an isolated browser context (independent cookie jar) so a second
 * admin or the invited user can be signed in concurrently with the owner.
 */
const openContextPage = async (browser: import('@playwright/test').Browser) => {
  const context: BrowserContext = await browser.newContext();
  const page = await context.newPage();
  return { context, page };
};

test('[ORGANISATIONS][INVITES]: accepted invite keeps its role across member settings, the invitation inbox and a second admin window', async ({
  page,
  browser,
}) => {
  const { user: owner, organisation } = await seedUser({
    isPersonalOrganisation: false,
  });

  const secondAdminEmail = `second-admin-${nanoid()}@test.documenso.com`;
  const [secondAdmin] = await seedOrganisationMembers({
    members: [
      {
        email: secondAdminEmail,
        name: 'Second Admin',
        organisationRole: OrganisationMemberRole.ADMIN,
      },
    ],
    organisationId: organisation.id,
  });

  const inviteeEmail = `invitee-role-${nanoid()}@test.documenso.com`;
  const invitee = await createVerifiedUser(inviteeEmail, 'Invitee Role Check');

  // Window 1: the owner opens organisation member settings and invites the
  // new member with the Admin role.
  await apiSignin({
    page,
    email: owner.email,
    redirectPath: `/o/${organisation.url}/settings/members`,
  });

  await page.getByRole('button', { name: 'Invite member' }).click();

  const inviteDialog = page.getByRole('dialog');
  await inviteDialog.getByRole('textbox', { name: 'Email address *' }).fill(inviteeEmail);
  await inviteDialog.getByRole('combobox').click();
  await page.getByRole('option', { name: 'Admin', exact: true }).click();
  await inviteDialog.getByRole('button', { name: 'Invite' }).click();

  await expect(inviteDialog).not.toBeVisible();

  // The Pending tab in the owner's member settings shows the invite with the
  // role chosen at creation.
  await page.goto(`${WEBAPP_BASE_URL}/o/${organisation.url}/settings/members?tab=invites`);
  const ownerPendingRow = page.getByRole('row').filter({ hasText: inviteeEmail });
  await expect(ownerPendingRow).toBeVisible();
  await expect(ownerPendingRow).toContainText('Admin');

  // Window 2: a second admin signs in and checks the same Pending list from
  // their own management entry.
  const secondAdminWindow = await openContextPage(browser);
  const adminPage = secondAdminWindow.page;
  await apiSignin({
    page: adminPage,
    email: secondAdmin.email,
    redirectPath: `/o/${organisation.url}/settings/members?tab=invites`,
  });

  const adminPendingRow = adminPage.getByRole('row').filter({ hasText: inviteeEmail });
  await expect(adminPendingRow).toBeVisible();
  await expect(adminPendingRow).toContainText('Admin');

  // Window 3: the invited user opens the invitation inbox and accepts.
  const inviteeWindow = await openContextPage(browser);
  const inviteePage = inviteeWindow.page;
  await apiSignin({
    page: inviteePage,
    email: inviteeEmail,
    redirectPath: '/settings/organisations',
  });

  await inviteePage.getByRole('button', { name: 'View invites' }).click();
  const inboxDialog = inviteePage.getByRole('dialog');
  await expect(inboxDialog).toBeVisible();
  await expect(inboxDialog).toContainText(organisation.name);
  // The inbox surfaces the role the invitation carries, so the invitee can
  // verify the final role before accepting.
  await expect(inboxDialog).toContainText('Admin');

  await inboxDialog.getByRole('button', { name: 'Accept' }).click();
  await expect(inviteePage.getByText('Invitation accepted').first()).toBeVisible();

  // The invite record is now ACCEPTED at version 1 and the membership carries
  // the exact role from the claimed invitation version.
  const acceptedInvite = await prisma.organisationMemberInvite.findFirstOrThrow({
    where: { email: inviteeEmail, organisationId: organisation.id },
  });
  expect(acceptedInvite.status).toBe(OrganisationMemberInviteStatus.ACCEPTED);
  expect(acceptedInvite.version).toBe(1);
  expect(acceptedInvite.organisationRole).toBe(OrganisationMemberRole.ADMIN);

  const internalRoles = await getInternalRoleForUser(invitee.id, organisation.id);
  expect(internalRoles).toEqual([OrganisationMemberRole.ADMIN]);

  // Back in the owner's member settings: the Active list shows the new member
  // as Organisation Admin and the Pending list no longer shows the invite.
  await page.goto(`${WEBAPP_BASE_URL}/o/${organisation.url}/settings/members?tab=members`);
  const ownerMemberRow = page.getByRole('row').filter({ hasText: inviteeEmail });
  await expect(ownerMemberRow).toBeVisible();
  await expect(ownerMemberRow).toContainText('Organisation Admin');

  await page.goto(`${WEBAPP_BASE_URL}/o/${organisation.url}/settings/members?tab=invites`);
  await expect(page.getByRole('row').filter({ hasText: inviteeEmail })).toHaveCount(0);

  // The second admin's window sees the same final role after reload.
  await adminPage.goto(`${WEBAPP_BASE_URL}/o/${organisation.url}/settings/members?tab=members`);
  const adminMemberRow = adminPage.getByRole('row').filter({ hasText: inviteeEmail });
  await expect(adminMemberRow).toBeVisible();
  await expect(adminMemberRow).toContainText('Organisation Admin');

  await secondAdminWindow.context.close();
  await inviteeWindow.context.close();
});

test('[ORGANISATIONS][INVITES]: after declining on the activation page the invite cannot be resubmitted and the records stay declined', async ({
  page,
}) => {
  const { organisation } = await seedUser({ isPersonalOrganisation: false });
  const inviteeEmail = `decline-${nanoid()}@test.documenso.com`;
  await createVerifiedUser(inviteeEmail, 'Decline Check');
  const invite = await createInvite(organisation.id, inviteeEmail, OrganisationMemberRole.MEMBER);

  // The activation page renders the role and the Decline action.
  await page.goto(`${WEBAPP_BASE_URL}/organisation/invite/${invite.token}`);
  await expect(page.getByRole('heading', { name: 'Organisation invitation' })).toBeVisible();
  await expect(page.getByText('Your role will be').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept' })).toBeVisible();

  // The email's decline link lands on the decline-only view (no Accept).
  await page.goto(`${WEBAPP_BASE_URL}/organisation/decline/${invite.token}`);
  await page.waitForURL(new RegExp(`/organisation/invite/${invite.token}\\?action=decline`));
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByRole('heading', { name: 'Invitation declined' })).toBeVisible();

  // Reloading the activation page renders the authoritative AlreadyDeclined
  // state instead of the submittable Pending form.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Invitation declined' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Decline' })).toHaveCount(0);

  // A stale direct accept attempt must be rejected and must not create a member.
  const acceptResponse = await trpcMutation(page, 'organisation.member.invite.accept', {
    token: invite.token,
  });
  expect(acceptResponse.ok()).toBeFalsy();

  // Declining again is idempotent.
  const declineAgainResponse = await trpcMutation(page, 'organisation.member.invite.decline', {
    token: invite.token,
  });
  expect(declineAgainResponse.ok()).toBeTruthy();

  const updatedInvite = await prisma.organisationMemberInvite.findUniqueOrThrow({
    where: { id: invite.id },
  });
  expect(updatedInvite.status).toBe(OrganisationMemberInviteStatus.DECLINED);
  expect(updatedInvite.version).toBe(1);

  const memberCount = await prisma.organisationMember.count({
    where: { organisationId: organisation.id, user: { email: inviteeEmail } },
  });
  expect(memberCount).toBe(0);
});

test('[ORGANISATIONS][INVITES]: concurrent accept versus decline and revoke resolve to one consistent outcome', async ({
  page,
}) => {
  const { user: owner, organisation } = await seedUser({ isPersonalOrganisation: false });
  const inviteeEmail1 = `race-decline-${nanoid()}@test.documenso.com`;
  const invitee1 = await createVerifiedUser(inviteeEmail1, 'Race Decline');
  const declineRaceInvite = await createInvite(organisation.id, inviteeEmail1, OrganisationMemberRole.MANAGER);

  // Accept and decline are fired at the same time against the same version.
  const [acceptResult, declineResult] = await Promise.allSettled([
    trpcMutation(page, 'organisation.member.invite.accept', { token: declineRaceInvite.token }),
    trpcMutation(page, 'organisation.member.invite.decline', { token: declineRaceInvite.token }),
  ]);

  // Both calls are HTTP responses (the loser carries an AppError envelope);
  // the database must show exactly one terminal outcome.
  expect(acceptResult.status).toBe('fulfilled');
  expect(declineResult.status).toBe('fulfilled');

  const afterDeclineRace = await prisma.organisationMemberInvite.findUniqueOrThrow({
    where: { id: declineRaceInvite.id },
  });
  const declineRaceRoles = await getInternalRoleForUser(invitee1.id, organisation.id);

  if (afterDeclineRace.status === OrganisationMemberInviteStatus.ACCEPTED) {
    expect(afterDeclineRace.version).toBe(1);
    expect(declineRaceRoles).toEqual([OrganisationMemberRole.MANAGER]);
  } else {
    expect(afterDeclineRace.status).toBe(OrganisationMemberInviteStatus.DECLINED);
    expect(afterDeclineRace.version).toBe(1);
    expect(declineRaceRoles).toBeNull();
  }

  // Accept versus admin revoke (delete) from the owner's management entry.
  const inviteeEmail2 = `race-revoke-${nanoid()}@test.documenso.com`;
  const invitee2 = await createVerifiedUser(inviteeEmail2, 'Race Revoke');
  const revokeRaceInvite = await createInvite(organisation.id, inviteeEmail2, OrganisationMemberRole.MEMBER);

  await apiSignin({
    page,
    email: owner.email,
    redirectPath: `/o/${organisation.url}/settings/members?tab=invites`,
  });

  const [acceptRevokeResult, deleteResult] = await Promise.allSettled([
    trpcMutation(page, 'organisation.member.invite.accept', { token: revokeRaceInvite.token }),
    trpcMutation(page, 'organisation.member.invite.deleteMany', {
      organisationId: organisation.id,
      invitationIds: [revokeRaceInvite.id],
    }),
  ]);

  expect(acceptRevokeResult.status).toBe('fulfilled');
  expect(deleteResult.status).toBe('fulfilled');

  const afterRevokeRace = await prisma.organisationMemberInvite.findUnique({
    where: { id: revokeRaceInvite.id },
  });
  const revokeRaceRoles = await getInternalRoleForUser(invitee2.id, organisation.id);

  if (afterRevokeRace === null) {
    // Revoke won: the invitation record is removed and no membership exists.
    expect(revokeRaceRoles).toBeNull();
  } else {
    // Accept won the versioned claim: the invite is ACCEPTED with the role
    // from creation and the conditional delete removed nothing.
    expect(afterRevokeRace.status).toBe(OrganisationMemberInviteStatus.ACCEPTED);
    expect(afterRevokeRace.version).toBe(1);
    expect(revokeRaceRoles).toEqual([OrganisationMemberRole.MEMBER]);
  }
});
