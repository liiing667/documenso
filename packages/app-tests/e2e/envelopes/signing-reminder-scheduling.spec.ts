import { DEFAULT_ENVELOPE_REMINDER_SETTINGS } from '@documenso/lib/constants/envelope-reminder';
import { jobs } from '@documenso/lib/jobs/client';
import { nanoid } from '@documenso/lib/universal/id';
import { prisma } from '@documenso/prisma';
import { seedPendingDocument } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';
import { DocumentSigningOrder, RecipientRole, SigningReminderRecordStatus, SigningStatus } from '@prisma/client';

import { apiSignin } from '../fixtures/authentication';

const DAY_MS = 24 * 60 * 60 * 1000;

const waitForRecordStatus = async (recipientId: number, status: SigningReminderRecordStatus, timeout = 30_000) => {
  await expect
    .poll(
      async () =>
        prisma.signingReminderRecord.findFirst({
          where: {
            recipientId,
            status,
          },
          orderBy: {
            createdAt: 'desc',
          },
          select: {
            id: true,
            batchId: true,
            status: true,
            attempts: true,
            lastError: true,
          },
        }),
      {
        timeout,
        message: `Expected a ${status} reminder record for recipient ${recipientId}`,
      },
    )
    .toBeTruthy();

  return await prisma.signingReminderRecord.findFirstOrThrow({
    where: {
      recipientId,
      status,
    },
    orderBy: {
      createdAt: 'desc',
    },
  });
};

const triggerSweepAndWait = async () => {
  await jobs.triggerJob({
    name: 'internal.send-signing-reminders-sweep',
    payload: {},
  });

  await expect
    .poll(
      async () => {
        const job = await prisma.backgroundJob.findFirst({
          where: {
            jobId: 'internal.send-signing-reminders-sweep',
          },
          orderBy: {
            createdAt: 'desc',
          },
          select: {
            status: true,
          },
        });

        return job?.status;
      },
      {
        timeout: 30_000,
      },
    )
    .toBe('COMPLETED');
};

const waitForRecordById = async (recordId: string, status: SigningReminderRecordStatus, timeout = 30_000) => {
  await expect
    .poll(
      async () =>
        prisma.signingReminderRecord.findUnique({
          where: {
            id: recordId,
          },
          select: {
            id: true,
            status: true,
            attempts: true,
            skipReason: true,
          },
        }),
      {
        timeout,
        message: `Expected reminder record ${recordId} to reach ${status}`,
      },
    )
    .toMatchObject({
      status,
    });

  return await prisma.signingReminderRecord.findUniqueOrThrow({
    where: {
      id: recordId,
    },
  });
};

test.describe('signing reminder scheduling obeys live state', () => {
  test('extended deadline unblocks a queued reminder; signing page and records page show the same batch', async ({
    page,
    browser,
  }) => {
    const { user, team } = await seedUser();

    const recipientEmail = `reminder-extend-${nanoid()}@test.documenso.com`;
    const document = await seedPendingDocument(user, team.id, [recipientEmail]);
    const [recipient] = document.recipients;

    await prisma.documentMeta.update({
      where: {
        id: document.documentMetaId,
      },
      data: {
        reminderSettings: DEFAULT_ENVELOPE_REMINDER_SETTINGS,
        signingOrder: DocumentSigningOrder.PARALLEL,
      },
    });

    // The reminder was scheduled while the deadline was still in the past.
    await prisma.recipient.update({
      where: {
        id: recipient.id,
      },
      data: {
        nextReminderAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    // The sweep must not dispatch to an expired recipient even though the
    // reminder schedule is due.
    await triggerSweepAndWait();

    const recordsBeforeExtension = await prisma.signingReminderRecord.count({
      where: {
        recipientId: recipient.id,
      },
    });
    expect(recordsBeforeExtension).toBe(0);

    // Admin extends the signing deadline after the reminder was queued.
    await prisma.recipient.update({
      where: {
        id: recipient.id,
      },
      data: {
        expiresAt: new Date(Date.now() + 7 * DAY_MS),
      },
    });

    // Owner opens the reminder records page and triggers the batch through
    // the real product entry (TRPC -> dispatcher -> job -> email).
    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/t/${team.url}/documents/${document.id}/reminders`,
    });

    await expect(page.getByRole('heading', { name: 'Reminder Records' })).toBeVisible();

    await page.getByRole('button', { name: 'Send due reminders now' }).click();

    const sentRecord = await waitForRecordStatus(recipient.id, SigningReminderRecordStatus.SENT);
    expect(sentRecord.batchId).toBeTruthy();

    const auditLog = await prisma.documentAuditLog.findFirst({
      where: {
        envelopeId: document.id,
        type: 'EMAIL_SENT',
        data: {
          path: ['emailType'],
          equals: 'REMINDER',
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    expect(auditLog).not.toBeNull();

    // The records page lists the same batch and recipient.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Reminder Records' })).toBeVisible();
    await expect(page.getByText(recipientEmail)).toBeVisible();
    await expect(page.getByText(sentRecord.batchId.slice(0, 8)).first()).toBeVisible();
    await expect(page.getByText('Sent').first()).toBeVisible();

    const signingLink = page.getByTestId(`reminder-signing-link-${sentRecord.id}`);
    await expect(signingLink).toHaveAttribute('href', `/sign/${recipient.token}`);

    // The backup/recipient enters through the direct link in a fresh
    // (unauthenticated) context and must read the EXTENDED live deadline,
    // not the expired state captured when the reminder was created.
    const recipientContext = await browser.newContext();
    const signPage = await recipientContext.newPage();

    await signPage.goto(`/sign/${recipient.token}`);
    await signPage.waitForURL(`**/sign/${recipient.token}`, { timeout: 15_000 });

    await expect(signPage.getByRole('heading', { name: 'Sign Document' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(signPage).not.toHaveURL(new RegExp(`/sign/${recipient.token}/expired$`));

    await recipientContext.close();

    // Back on the records page the same batch is still the one recorded.
    await expect(page.getByTestId(`reminder-record-${sentRecord.id}`)).toBeVisible();
  });

  test('signing order and expiry gate dispatch; the requeue entry retries a failed record', async () => {
    const { user, team } = await seedUser();

    const firstEmail = `order-first-${nanoid()}@test.documenso.com`;
    const secondEmail = `order-second-${nanoid()}@test.documenso.com`;
    const document = await seedPendingDocument(user, team.id, [firstEmail, secondEmail]);
    const [firstRecipient, secondRecipient] = document.recipients;

    await prisma.documentMeta.update({
      where: {
        id: document.documentMetaId,
      },
      data: {
        reminderSettings: DEFAULT_ENVELOPE_REMINDER_SETTINGS,
        signingOrder: DocumentSigningOrder.SEQUENTIAL,
      },
    });

    const duePast = new Date(Date.now() - 60_000);

    await prisma.recipient.update({
      where: { id: firstRecipient.id },
      data: {
        signingOrder: 1,
        nextReminderAt: duePast,
      },
    });

    await prisma.recipient.update({
      where: { id: secondRecipient.id },
      data: {
        signingOrder: 2,
        nextReminderAt: duePast,
        // Later step AND expired: doubly ineligible.
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    await triggerSweepAndWait();

    // The active first step is reminded; the later/expired second step is
    // filtered before a batch record is created.
    const firstSent = await waitForRecordStatus(firstRecipient.id, SigningReminderRecordStatus.SENT);

    await expect
      .poll(
        async () =>
          prisma.signingReminderRecord.count({
            where: {
              recipientId: secondRecipient.id,
            },
          }),
        {
          timeout: 5_000,
        },
      )
      .toBe(0);

    // Advance the order (first signer completes) and extend the second
    // recipient's deadline; the next sweep must now remind the second step.
    await prisma.recipient.update({
      where: { id: firstRecipient.id },
      data: {
        signingStatus: SigningStatus.SIGNED,
        signedAt: new Date(),
      },
    });

    await prisma.recipient.update({
      where: { id: secondRecipient.id },
      data: {
        expiresAt: new Date(Date.now() + 7 * DAY_MS),
        nextReminderAt: new Date(Date.now() - 30_000),
      },
    });

    await triggerSweepAndWait();

    const secondSent = await waitForRecordStatus(secondRecipient.id, SigningReminderRecordStatus.SENT);
    expect(secondSent.batchId).not.toBe(firstSent.batchId);

    // Simulate a failed delivery for the still-pending second recipient and
    // use the records page requeue entry.
    const failedBatch = await prisma.signingReminderBatch.create({
      data: {
        trigger: 'MANUAL',
        envelopeId: document.id,
        teamId: team.id,
        actorUserId: user.id,
        total: 1,
        status: 'COMPLETED',
      },
    });

    const failedRecord = await prisma.signingReminderRecord.create({
      data: {
        batchId: failedBatch.id,
        envelopeId: document.id,
        recipientId: secondRecipient.id,
        status: SigningReminderRecordStatus.FAILED,
        scheduledFor: new Date(),
        recipientEmail: secondRecipient.email,
        recipientName: secondRecipient.name,
        recipientRole: RecipientRole.SIGNER,
        attempts: 1,
        lastError: 'simulated SMTP outage',
      },
    });

    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/t/${team.url}/documents/${document.id}/reminders`,
    });

    await expect(page.getByRole('heading', { name: 'Reminder Records' })).toBeVisible();

    const requeueButton = page.getByTestId(`requeue-reminder-${failedRecord.id}`);
    await expect(requeueButton).toBeVisible();
    await requeueButton.click();

    // The requeue retries the SAME record/batch; attempts advance.
    const requeuedRecord = await waitForRecordById(failedRecord.id, SigningReminderRecordStatus.SENT);
    expect(requeuedRecord.batchId).toBe(failedBatch.id);
    expect(requeuedRecord.attempts).toBeGreaterThanOrEqual(2);

    // Adversarial: requeuing a record for an already-signed recipient is
    // refused by live eligibility and lands as SKIPPED, never a duplicate send.
    const signedFailedBatch = await prisma.signingReminderBatch.create({
      data: {
        trigger: 'MANUAL',
        envelopeId: document.id,
        teamId: team.id,
        actorUserId: user.id,
        total: 1,
        status: 'COMPLETED',
      },
    });

    const signedFailedRecord = await prisma.signingReminderRecord.create({
      data: {
        batchId: signedFailedBatch.id,
        envelopeId: document.id,
        recipientId: firstRecipient.id,
        status: SigningReminderRecordStatus.FAILED,
        scheduledFor: new Date(),
        recipientEmail: firstRecipient.email,
        recipientName: firstRecipient.name,
        recipientRole: RecipientRole.SIGNER,
        attempts: 1,
        lastError: 'simulated failure',
      },
    });

    await page.reload();
    await expect(page.getByTestId(`requeue-reminder-${signedFailedRecord.id}`)).toBeVisible();
    await page.getByTestId(`requeue-reminder-${signedFailedRecord.id}`).click();

    await expect
      .poll(
        async () =>
          prisma.signingReminderRecord.findUnique({
            where: { id: signedFailedRecord.id },
            select: { status: true, skipReason: true },
          }),
        {
          timeout: 30_000,
        },
      )
      .toMatchObject({
        status: SigningReminderRecordStatus.SKIPPED,
        skipReason: 'recipient-signed-or-rejected',
      });
  });
});
