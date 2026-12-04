import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { prisma } from '@documenso/prisma';
import { seedBlankDocument, seedTeamDocuments } from '@documenso/prisma/seed/documents';
import { seedBlankFolder } from '@documenso/prisma/seed/folders';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { FolderType } from '@prisma/client';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';
import { openDropdownMenu } from '../fixtures/generic';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();

const callFolderUpdate = async (page: Page, input: { folderId: string; data: { parentId?: string | null } }) => {
  return await page.context().request.post(`${WEBAPP_BASE_URL}/api/trpc/folder.updateFolder`, {
    headers: {
      ...WEBAPP_ORIGIN_HEADERS,
      'content-type': 'application/json',
    },
    data: JSON.stringify({ json: input }),
  });
};

const callFolderDelete = async (page: Page, folderId: string) => {
  return await page.context().request.post(`${WEBAPP_BASE_URL}/api/trpc/folder.deleteFolder`, {
    headers: {
      ...WEBAPP_ORIGIN_HEADERS,
      'content-type': 'application/json',
    },
    data: JSON.stringify({ json: { folderId } }),
  });
};

const getFolderBreadcrumbsPayload = async (page: Page, parentId: string) => {
  const input = encodeURIComponent(JSON.stringify({ json: { parentId, type: FolderType.DOCUMENT } }));
  const res = await page.context().request.get(`${WEBAPP_BASE_URL}/api/trpc/folder.getFolders?input=${input}`);

  const body = (await res.json()) as {
    result?: { data?: { json?: { folders: unknown[]; breadcrumbs: unknown[] } } };
  };

  return body.result?.data?.json;
};

test('[FOLDERS]: moving a folder that contains documents keeps the tree, list and breadcrumbs consistent', async ({
  page,
}) => {
  const runId = Math.random().toString(36).slice(2, 10);
  const { team, teamOwner } = await seedTeamDocuments();

  const destination = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Destination Vault ${runId}`,
      teamId: team.id,
    },
  });

  const source = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Moving Archive ${runId}`,
      teamId: team.id,
    },
  });

  const sourceDocument = await seedBlankDocument(teamOwner, team.id, {
    createDocumentOptions: {
      title: `Source Master Agreement ${runId}`,
      folderId: source.id,
    },
  });

  const subfolder = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Nested Reports ${runId}`,
      parentId: source.id,
      teamId: team.id,
    },
  });

  const subfolderDocument = await seedBlankDocument(teamOwner, team.id, {
    createDocumentOptions: {
      title: `Nested Report ${runId}`,
      folderId: subfolder.id,
    },
  });

  await apiSignin({
    page,
    email: teamOwner.email,
    redirectPath: `/t/${team.url}/documents`,
  });

  // Move the folder that contains documents into another root folder via the
  // real move entry point.
  const sourceCard = page.locator(`[data-folder-id="${source.id}"]`).first();
  await sourceCard.scrollIntoViewIfNeeded();
  await openDropdownMenu(page, sourceCard.getByTestId('folder-card-more-button'));
  await page.getByRole('menuitem', { name: 'Move' }).click();

  await page.getByRole('button', { name: destination.name, exact: true }).click();
  await page.getByRole('button', { name: 'Move' }).click();

  await expect(page.getByText('Folder moved successfully')).toBeVisible();

  // The moved folder now appears inside the destination in the document page grid.
  await page.goto(`/t/${team.url}/documents/f/${destination.id}`);
  await expect(page.locator(`[data-folder-id="${source.id}"]`)).toBeVisible();

  const destinationBreadcrumbs = page.getByTestId('folder-grid-breadcrumbs');
  await expect(destinationBreadcrumbs.getByRole('link', { name: destination.name })).toHaveAttribute(
    'href',
    `/t/${team.url}/documents/f/${destination.id}`,
  );

  // Open the moved folder and verify the breadcrumb chain reflects the new parent.
  await page.locator(`[data-folder-id="${source.id}"]`).click();

  const sourceBreadcrumbs = page.getByTestId('folder-grid-breadcrumbs');
  await expect(sourceBreadcrumbs.getByRole('link', { name: destination.name })).toHaveAttribute(
    'href',
    `/t/${team.url}/documents/f/${destination.id}`,
  );
  await expect(sourceBreadcrumbs.getByRole('link', { name: source.name })).toHaveAttribute(
    'href',
    `/t/${team.url}/documents/f/${source.id}`,
  );

  // The document directly owned by the moved folder is still listed.
  await expect(page.getByText(sourceDocument.title).first()).toBeVisible();
  await expect(page.locator(`[data-folder-id="${subfolder.id}"]`)).toBeVisible();

  // The nested subtree moved with the folder and its document remains reachable.
  await page.locator(`[data-folder-id="${subfolder.id}"]`).click();
  await expect(page.getByText(subfolderDocument.title).first()).toBeVisible();

  const nestedBreadcrumbs = page.getByTestId('folder-grid-breadcrumbs');
  await expect(nestedBreadcrumbs.getByRole('link', { name: destination.name })).toBeVisible();
  await expect(nestedBreadcrumbs.getByRole('link', { name: source.name })).toBeVisible();
  await expect(nestedBreadcrumbs.getByRole('link', { name: subfolder.name })).toBeVisible();

  // The dedicated folder list agrees with the grid: the source is no longer at root
  // and is listed under its new parent via the parentId query.
  await page.goto(`/t/${team.url}/documents/folders`);
  await expect(page.locator(`[data-folder-id="${source.id}"]`)).not.toBeVisible();
  await expect(page.locator(`[data-folder-id="${destination.id}"]`)).toBeVisible();

  await page.goto(`/t/${team.url}/documents/folders?parentId=${destination.id}`);
  await expect(page.locator(`[data-folder-id="${source.id}"]`)).toBeVisible();

  // The database committed the tree move and kept document ownership intact.
  const movedSource = await prisma.folder.findUniqueOrThrow({
    where: { id: source.id },
  });
  expect(movedSource.parentId).toBe(destination.id);

  const movedSourceDocument = await prisma.envelope.findUniqueOrThrow({
    where: { id: sourceDocument.id },
  });
  expect(movedSourceDocument.folderId).toBe(source.id);

  const movedSubfolderDocument = await prisma.envelope.findUniqueOrThrow({
    where: { id: subfolderDocument.id },
  });
  expect(movedSubfolderDocument.folderId).toBe(subfolder.id);
});

test('[FOLDERS]: the server rejects moving a folder into itself or its own subfolder', async ({ page }) => {
  const runId = Math.random().toString(36).slice(2, 10);
  const { team, teamOwner } = await seedTeamDocuments();

  const parent = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Cycle Parent ${runId}`,
      teamId: team.id,
    },
  });

  const child = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Cycle Child ${runId}`,
      parentId: parent.id,
      teamId: team.id,
    },
  });

  const parentDocument = await seedBlankDocument(teamOwner, team.id, {
    createDocumentOptions: {
      title: `Parent Safe Document ${runId}`,
      folderId: parent.id,
    },
  });

  await apiSignin({
    page,
    email: teamOwner.email,
    redirectPath: `/t/${team.url}/documents`,
  });

  // Adversarial path: bypass the picker and ask the server to create a cycle.
  const moveIntoSubfolder = await callFolderUpdate(page, {
    folderId: parent.id,
    data: { parentId: child.id },
  });
  expect(moveIntoSubfolder.status()).toBe(400);
  expect(JSON.stringify(await moveIntoSubfolder.json())).toContain('INVALID_REQUEST');

  const moveIntoItself = await callFolderUpdate(page, {
    folderId: parent.id,
    data: { parentId: parent.id },
  });
  expect(moveIntoItself.status()).toBe(400);
  expect(JSON.stringify(await moveIntoItself.json())).toContain('INVALID_REQUEST');

  // The rejected moves must not have mutated the tree or document ownership.
  const unchangedParent = await prisma.folder.findUniqueOrThrow({
    where: { id: parent.id },
  });
  expect(unchangedParent.parentId).toBeNull();

  const unchangedChild = await prisma.folder.findUniqueOrThrow({
    where: { id: child.id },
  });
  expect(unchangedChild.parentId).toBe(parent.id);

  const unchangedDocument = await prisma.envelope.findUniqueOrThrow({
    where: { id: parentDocument.id },
  });
  expect(unchangedDocument.folderId).toBe(parent.id);

  // The folder and its document remain reachable through the normal UI.
  await page.goto(`/t/${team.url}/documents/f/${parent.id}`);
  await expect(page.getByTestId('folder-grid-breadcrumbs').getByRole('link', { name: parent.name })).toBeVisible();
  await expect(page.getByText(parentDocument.title).first()).toBeVisible();
});

test('[FOLDERS]: concurrent deletion of a parent and subfolder leaves documents at root and resolvable breadcrumbs', async ({
  page,
}) => {
  const runId = Math.random().toString(36).slice(2, 10);
  const { team, teamOwner } = await seedTeamDocuments();

  const rootFolder = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Race Root ${runId}`,
      teamId: team.id,
    },
  });

  const childFolder = await seedBlankFolder(teamOwner, team.id, {
    createFolderOptions: {
      name: `Race Child ${runId}`,
      parentId: rootFolder.id,
      teamId: team.id,
    },
  });

  const rootDocument = await seedBlankDocument(teamOwner, team.id, {
    createDocumentOptions: {
      title: `Race Root Document ${runId}`,
      folderId: rootFolder.id,
    },
  });

  const childDocument = await seedBlankDocument(teamOwner, team.id, {
    createDocumentOptions: {
      title: `Race Child Document ${runId}`,
      folderId: childFolder.id,
    },
  });

  await apiSignin({
    page,
    email: teamOwner.email,
    redirectPath: `/t/${team.url}/documents`,
  });

  // Two deletes racing over the same tree must serialize via the tree lock and
  // never surface a 5xx or leave a document pointing at a deleted folder.
  const [deleteRootResponse, deleteChildResponse] = await Promise.all([
    callFolderDelete(page, rootFolder.id),
    callFolderDelete(page, childFolder.id),
  ]);

  for (const response of [deleteRootResponse, deleteChildResponse]) {
    expect([200, 404, 409]).toContain(response.status());
  }

  await expect
    .poll(async () => {
      const [root, child] = await Promise.all([
        prisma.folder.findUnique({ where: { id: rootFolder.id } }),
        prisma.folder.findUnique({ where: { id: childFolder.id } }),
      ]);
      return root === null && child === null;
    })
    .toBe(true);

  const remainingDocuments = await prisma.envelope.findMany({
    where: {
      id: {
        in: [rootDocument.id, childDocument.id],
      },
    },
    select: {
      folderId: true,
    },
  });

  expect(remainingDocuments).toHaveLength(2);
  for (const document of remainingDocuments) {
    expect(document.folderId).toBeNull();
  }

  // Breadcrumbs for a deleted folder resolve to an empty chain instead of
  // linking a missing parent node.
  const breadcrumbPayload = await getFolderBreadcrumbsPayload(page, rootFolder.id);
  expect(breadcrumbPayload?.breadcrumbs ?? []).toEqual([]);
  expect(breadcrumbPayload?.folders ?? []).toEqual([]);

  // The rehomed documents are recoverable from the root documents list.
  await page.goto(`/t/${team.url}/documents`);
  await expect(page.getByText(rootDocument.title).first()).toBeVisible();
  await expect(page.getByText(childDocument.title).first()).toBeVisible();
});
