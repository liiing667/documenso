import { DocumentSigningOrder, DocumentStatus, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { evaluateRecipientReminderEligibility } from './reminder-eligibility';

const NOW = new Date('2026-12-06T12:00:00.000Z');
const FUTURE = new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000);
const PAST = new Date(NOW.getTime() - 60_000);

const buildEnvelope = (
  overrides: {
    status?: DocumentStatus;
    deletedAt?: Date | null;
    signingOrder?: DocumentSigningOrder | null;
    recipients?: Array<{
      id: number;
      role?: RecipientRole;
      signingStatus?: SigningStatus;
      signingOrder?: number | null;
    }>;
  } = {},
) => ({
  status: overrides.status ?? DocumentStatus.PENDING,
  deletedAt: overrides.deletedAt ?? null,
  signatureLevel: 'SES',
  documentMeta: {
    signingOrder: overrides.signingOrder ?? DocumentSigningOrder.PARALLEL,
  },
  recipients: overrides.recipients ?? [
    {
      id: 1,
      role: RecipientRole.SIGNER,
      signingStatus: SigningStatus.NOT_SIGNED,
      signingOrder: null,
    },
  ],
});

const buildRecipient = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  role: RecipientRole.SIGNER,
  signingStatus: SigningStatus.NOT_SIGNED,
  sendStatus: SendStatus.SENT,
  expiresAt: null as Date | null,
  signingOrder: null as number | null,
  documentDeletedAt: null as Date | null,
  ...overrides,
});

describe('evaluateRecipientReminderEligibility', () => {
  it('allows an active parallel recipient with no deadline', () => {
    const result = evaluateRecipientReminderEligibility({
      recipient: buildRecipient(),
      envelope: buildEnvelope(),
      now: NOW,
    });

    expect(result).toEqual({ eligible: true });
  });

  it('blocks an expired recipient and allows them again after an admin extension', () => {
    const expired = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ expiresAt: PAST }),
      envelope: buildEnvelope(),
      now: NOW,
    });
    expect(expired).toEqual({ eligible: false, reason: 'recipient-expired' });

    const extended = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ expiresAt: FUTURE }),
      envelope: buildEnvelope(),
      now: NOW,
    });
    expect(extended).toEqual({ eligible: true });
  });

  it('blocks recipients who signed, are CC, were never sent or were removed', () => {
    const signed = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ signingStatus: SigningStatus.SIGNED }),
      envelope: buildEnvelope(),
      now: NOW,
    });
    expect(signed).toMatchObject({ eligible: false, reason: 'recipient-signed-or-rejected' });

    const cc = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ role: RecipientRole.CC }),
      envelope: buildEnvelope(),
      now: NOW,
    });
    expect(cc).toMatchObject({ eligible: false, reason: 'recipient-cc' });

    const notSent = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ sendStatus: SendStatus.NOT_SENT }),
      envelope: buildEnvelope(),
      now: NOW,
    });
    expect(notSent).toMatchObject({ eligible: false, reason: 'recipient-not-sent' });

    const removed = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ documentDeletedAt: PAST }),
      envelope: buildEnvelope(),
      now: NOW,
    });
    expect(removed).toMatchObject({ eligible: false, reason: 'recipient-removed' });
  });

  it('blocks when the envelope is no longer pending or is deleted', () => {
    const completed = evaluateRecipientReminderEligibility({
      recipient: buildRecipient(),
      envelope: buildEnvelope({ status: DocumentStatus.COMPLETED }),
      now: NOW,
    });
    expect(completed).toMatchObject({ eligible: false, reason: 'envelope-not-pending' });

    const deleted = evaluateRecipientReminderEligibility({
      recipient: buildRecipient(),
      envelope: buildEnvelope({ deletedAt: PAST }),
      now: NOW,
    });
    expect(deleted).toMatchObject({ eligible: false, reason: 'envelope-deleted' });
  });

  it('in sequential mode only reminds the active signing step', () => {
    const blockedEnvelope = buildEnvelope({
      signingOrder: DocumentSigningOrder.SEQUENTIAL,
      recipients: [
        { id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED, signingOrder: 1 },
        { id: 2, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED, signingOrder: 2 },
      ],
    });

    const laterStep = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ id: 2, signingOrder: 2 }),
      envelope: blockedEnvelope,
      now: NOW,
    });
    expect(laterStep).toMatchObject({ eligible: false, reason: 'signing-order-not-turn' });

    const firstStep = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ id: 1, signingOrder: 1 }),
      envelope: blockedEnvelope,
      now: NOW,
    });
    expect(firstStep).toEqual({ eligible: true });

    // Once the first signer completes, the later step becomes the active turn.
    const advancedEnvelope = buildEnvelope({
      signingOrder: DocumentSigningOrder.SEQUENTIAL,
      recipients: [
        { id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED, signingOrder: 1 },
        { id: 2, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED, signingOrder: 2 },
      ],
    });

    const advancedLaterStep = evaluateRecipientReminderEligibility({
      recipient: buildRecipient({ id: 2, signingOrder: 2 }),
      envelope: advancedEnvelope,
      now: NOW,
    });
    expect(advancedLaterStep).toEqual({ eligible: true });
  });
});
