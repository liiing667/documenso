import { prisma } from '@documenso/prisma';
import { seedTeam } from '@documenso/prisma/seed/teams';
import { seedTemplate } from '@documenso/prisma/seed/templates';
import { expect, test } from '@playwright/test';
import { EnvelopeType } from '@prisma/client';

import { apiSignin } from '../fixtures/authentication';
import { openDropdownMenu } from '../fixtures/generic';

test('[TEMPLATES]: bulk send via CSV from the table action dropdown', async ({ page }) => {
  const { team, owner } = await seedTeam();

  await seedTemplate({
    title: 'Bulk send template',
    userId: owner.id,
    teamId: team.id,
  });

  const uniqueRecipientEmail = `bulk-send-${Date.now()}@documenso.com`;

  await apiSignin({
    page,
    email: owner.email,
    redirectPath: `/t/${team.url}/templates`,
  });

  const actionBtn = page
    .getByRole('row', { name: 'Bulk send template' })
    .getByRole('cell', { name: 'Use Template' })
    .getByRole('button')
    .nth(1);

  await openDropdownMenu(page, actionBtn);

  await page.getByText('Bulk Send via CSV').click();

  const dialog = page.getByRole('dialog').filter({ hasText: 'Bulk Send Template via CSV' });

  await expect(dialog).toBeVisible();

  // Opening the native file picker blurs the window. Radix dropdown menus close themselves on
  // window blur, which used to unmount this dialog when it was nested inside the menu content,
  // silently discarding the user's file selection.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));

  await expect(dialog).toBeVisible();

  const csv = ['recipient_1_email,recipient_1_name', `${uniqueRecipientEmail},Bulk Recipient`].join(
    '\n',
  );

  await dialog.getByTestId('bulk-send-csv-input').setInputFiles({
    name: 'bulk-send.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });

  await expect(dialog.getByText('bulk-send.csv')).toBeVisible();

  await dialog.getByRole('button', { name: 'Upload and Process' }).click();

  await expect(page.getByText('Your bulk send has been initiated').first()).toBeVisible();

  // The bulk send runs as a background job, so poll for the created document.
  await expect
    .poll(
      async () =>
        await prisma.envelope.count({
          where: {
            type: EnvelopeType.DOCUMENT,
            teamId: team.id,
            recipients: {
              some: {
                email: uniqueRecipientEmail,
              },
            },
          },
        }),
      { timeout: 30_000 },
    )
    .toBe(1);
});

test('[TEMPLATES]: bulk send reports per-row failures and only retries the failed rows', async ({
  page,
}) => {
  const { team, owner } = await seedTeam();

  await seedTemplate({
    title: 'Bulk send retry template',
    userId: owner.id,
    teamId: team.id,
  });

  const runId = Date.now();
  const firstRowEmail = `bulk-ok-${runId}@documenso.com`;
  const secondRowEmail = `bulk-fixed-${runId}@documenso.com`;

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

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));

  // Row 2 deliberately contains an invalid email so the first upload has one
  // good row and one bad row.
  const initialCsv = [
    'recipient_1_email,recipient_1_name',
    `${firstRowEmail},Good Row`,
    'not-a-valid-email,Bad Row',
  ].join('\n');

  await dialog.getByTestId('bulk-send-csv-input').setInputFiles({
    name: 'bulk-send-with-bad-row.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(initialCsv),
  });

  await dialog.getByRole('button', { name: 'Upload and Process' }).click();

  // The upload is accepted and the per-row results table appears.
  await expect(dialog.getByText('Row results')).toBeVisible();
  await expect(dialog.getByText('1 succeeded · 1 failed · 2 total')).toBeVisible();

  const resultsTable = dialog.locator('table');

  await expect(resultsTable.getByText('1')).toBeVisible();
  await expect(resultsTable.getByText('Success')).toBeVisible();
  await expect(resultsTable.getByText('2')).toBeVisible();
  await expect(resultsTable.getByText('Failed')).toBeVisible();

  // The valid row creates exactly one draft document; the bad row creates none.
  await expect
    .poll(
      async () =>
        await prisma.envelope.count({
          where: {
            type: EnvelopeType.DOCUMENT,
            teamId: team.id,
            recipients: {
              some: {
                email: firstRowEmail,
              },
            },
          },
        }),
      { timeout: 30_000 },
    )
    .toBe(1);

  const documentsForBadRow = await prisma.envelope.count({
    where: {
      type: EnvelopeType.DOCUMENT,
      teamId: team.id,
      recipients: {
        some: {
          name: 'Bad Row',
        },
      },
    },
  });

  expect(documentsForBadRow).toBe(0);

  // Fix only the failed row. The corrected CSV has one row because only one
  // row failed; the successful row must never be created again.
  const correctedCsv = ['recipient_1_email,recipient_1_name', `${secondRowEmail},Fixed Row`].join(
    '\n',
  );

  await dialog.getByTestId('bulk-send-retry-csv-input').setInputFiles({
    name: 'bulk-send-corrected.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(correctedCsv),
  });

  await expect(dialog.getByText('2 succeeded · 0 failed · 2 total')).toBeVisible({
    timeout: 30_000,
  });

  await expect
    .poll(
      async () =>
        await prisma.envelope.count({
          where: {
            type: EnvelopeType.DOCUMENT,
            teamId: team.id,
            recipients: {
              some: {
                email: secondRowEmail,
              },
            },
          },
        }),
      { timeout: 30_000 },
    )
    .toBe(1);

  // Final draft list: one document per CSV row, and no duplicates for the row
  // that already succeeded on the first upload.
  const totalDrafts = await prisma.envelope.count({
    where: {
      type: EnvelopeType.DOCUMENT,
      teamId: team.id,
      recipients: {
        some: {
          email: {
            in: [firstRowEmail, secondRowEmail],
          },
        },
      },
    },
  });

  expect(totalDrafts).toBe(2);

  // The failure-row table now shows every row as successful with an envelope id.
  await expect(dialog.getByText('2 succeeded · 0 failed · 2 total')).toBeVisible();
  await expect(dialog.getByText('Failed')).toHaveCount(0);
  expect(dialog.getByText('Upload corrected CSV and retry failed rows')).toHaveCount(0);

  const importRow = await prisma.templateBulkSendImportRow.findFirstOrThrow({
    where: {
      rowNumber: 1,
    },
  });

  // The originally successful row was never retried.
  expect(importRow.attempts).toBe(1);
  expect(importRow.envelopeId).not.toBeNull();

  // Cross-check every created draft through the document drafts list model:
  // one envelope per CSV row, and the first row's draft was not duplicated by
  // the retry.
  const drafts = await prisma.envelope.findMany({
    where: {
      type: EnvelopeType.DOCUMENT,
      teamId: team.id,
      recipients: {
        some: {
          email: {
            in: [firstRowEmail, secondRowEmail],
          },
        },
      },
    },
    include: {
      recipients: {
        select: {
          email: true,
        },
      },
    },
  });

  expect(drafts).toHaveLength(2);
  expect(
    drafts.flatMap((draft) => draft.recipients.map((recipient) => recipient.email)).sort(),
  ).toEqual([firstRowEmail, secondRowEmail].sort());
});
