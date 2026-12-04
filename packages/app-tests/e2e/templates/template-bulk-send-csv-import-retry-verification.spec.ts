import { prisma } from '@documenso/prisma';
import { seedTeam } from '@documenso/prisma/seed/teams';
import { seedTemplate } from '@documenso/prisma/seed/templates';
import { expect, test } from '@playwright/test';
import { EnvelopeType } from '@prisma/client';

import { apiSignin } from '../fixtures/authentication';
import { openDropdownMenu } from '../fixtures/generic';

const unique = (label: string) => `bulk-retry-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test('[TEMPLATES]: bulk send reports per-row results and retries only failed rows under the same import', async ({
  page,
}) => {
  const { team, owner } = await seedTeam();

  await seedTemplate({
    title: 'Bulk send retry template',
    userId: owner.id,
    teamId: team.id,
  });

  const goodRowOneEmail = `${unique('good1')}@documenso.com`;
  const goodRowThreeEmail = `${unique('good3')}@documenso.com`;
  const fixedRowTwoEmail = `${unique('fixed2')}@documenso.com`;

  await apiSignin({
    page,
    email: owner.email,
    redirectPath: `/t/${team.url}/templates`,
  });

  const actionBtn = page
    .getByRole('row', { name: 'Bulk send retry template' })
    .getByRole('cell', { name: 'Use Template' })
    .getByRole('button')
    .nth(1);

  await openDropdownMenu(page, actionBtn);

  await page.getByText('Bulk Send via CSV').click();

  const dialog = page.getByRole('dialog').filter({ hasText: 'Bulk Send Template via CSV' });

  await expect(dialog).toBeVisible();

  // Opening the native file picker blurs the window; the dialog must survive it.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));

  await expect(dialog).toBeVisible();

  const badCsv = [
    'recipient_1_email,recipient_1_name',
    `${goodRowOneEmail},Good One`,
    'not-a-valid-email,Bad Row',
    `${goodRowThreeEmail},Good Three`,
  ].join('\n');

  await dialog.locator('input[type="file"]').first().setInputFiles({
    name: 'bulk-send-with-bad-row.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(badCsv),
  });

  await expect(dialog.getByText('bulk-send-with-bad-row.csv')).toBeVisible();

  await dialog.getByRole('button', { name: 'Upload and Process' }).click();

  await expect(page.getByText('Your bulk send has been initiated').first()).toBeVisible();

  // The per-row results table appears and the bad row is listed as failed with
  // its column and reason in the dedicated failed-rows table.
  await expect(dialog.getByTestId('bulk-send-results')).toBeVisible();
  await expect(dialog.getByTestId('bulk-send-failed-rows-table')).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByTestId('bulk-send-failed-row-2')).toContainText('2');
  await expect(dialog.getByTestId('bulk-send-failed-row-2')).toContainText('recipient_1_email');

  // The two valid rows produce exactly two draft documents; the bad row never
  // creates one.
  await expect
    .poll(
      async () =>
        await prisma.envelope.count({
          where: {
            type: EnvelopeType.DOCUMENT,
            teamId: team.id,
            recipients: { some: { email: { in: [goodRowOneEmail, goodRowThreeEmail] } } },
          },
        }),
      { timeout: 30_000 },
    )
    .toBe(2);

  await expect
    .poll(
      async () =>
        await prisma.envelope.count({
          where: {
            type: EnvelopeType.DOCUMENT,
            teamId: team.id,
            recipients: { some: { email: 'not-a-valid-email' } },
          },
        }),
      { timeout: 5_000 },
    )
    .toBe(0);

  // Wait for the initial run to settle: the two valid rows are marked created
  // in the same per-row table before the corrected retry is submitted.
  await expect(dialog.getByTestId('bulk-send-import-row-1')).toContainText('Created', { timeout: 30_000 });
  await expect(dialog.getByTestId('bulk-send-import-row-3')).toContainText('Created', { timeout: 30_000 });

  // Fix only the bad row and upload the corrected CSV through the same import.
  const fixedCsv = [
    'recipient_1_email,recipient_1_name',
    `${goodRowOneEmail},Good One`,
    `${fixedRowTwoEmail},Fixed Two`,
    `${goodRowThreeEmail},Good Three`,
  ].join('\n');

  await dialog.getByTestId('bulk-send-retry-csv-input').setInputFiles({
    name: 'bulk-send-fixed.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(fixedCsv),
  });

  await expect(dialog.getByText('bulk-send-fixed.csv')).toBeVisible();

  await dialog.getByTestId('bulk-send-retry-button').click();

  // The retried row reaches Created state in the same per-row table.
  await expect(dialog.getByTestId('bulk-send-import-row-2')).toContainText('Created', { timeout: 30_000 });
  await expect(dialog.getByTestId('bulk-send-failed-rows-panel')).toHaveCount(0, { timeout: 30_000 });

  // The fixed row creates exactly one new draft.
  await expect
    .poll(
      async () =>
        await prisma.envelope.count({
          where: {
            type: EnvelopeType.DOCUMENT,
            teamId: team.id,
            recipients: { some: { email: fixedRowTwoEmail } },
          },
        }),
      { timeout: 30_000 },
    )
    .toBe(1);

  // The original successful rows were not recreated: each of the three
  // recipients has exactly one draft and the team has exactly three bulk drafts.
  for (const email of [goodRowOneEmail, fixedRowTwoEmail, goodRowThreeEmail]) {
    await expect
      .poll(
        async () =>
          await prisma.envelope.count({
            where: {
              type: EnvelopeType.DOCUMENT,
              teamId: team.id,
              recipients: { some: { email } },
            },
          }),
        { timeout: 10_000 },
      )
      .toBe(1);
  }

  const draftCount = await prisma.envelope.count({
    where: {
      type: EnvelopeType.DOCUMENT,
      teamId: team.id,
      title: 'Bulk send retry template',
    },
  });

  expect(draftCount).toBe(3);

  // All rows belong to a single import identity and the retry closed it out.
  await expect
    .poll(
      async () => {
        const imports = await prisma.templateBulkSendImport.findMany({
          where: { teamId: team.id },
          include: { rows: true },
        });

        return {
          importCount: imports.length,
          rowCount: imports[0]?.rows.length ?? 0,
          successCount: imports[0]?.successCount ?? -1,
          failedCount: imports[0]?.failedCount ?? -1,
          status: imports[0]?.status ?? '',
        };
      },
      { timeout: 30_000 },
    )
    .toEqual({ importCount: 1, rowCount: 3, successCount: 3, failedCount: 0, status: 'COMPLETED' });

  // Cross-check the document drafts list in the UI.
  await page.goto(`/t/${team.url}/documents`);

  await expect
    .poll(
      async () =>
        await page
          .getByRole('row', { name: /Bulk send retry template/ })
          .count(),
      { timeout: 30_000 },
    )
    .toBe(3);

  // Every draft row links into its document; the three unique recipients are
  // represented by the three drafts created across the initial run and retry.
  await expect(page.getByRole('link', { name: /Bulk send retry template/ }).first()).toBeVisible();
});
