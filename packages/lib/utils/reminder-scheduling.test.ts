import { describe, expect, it } from 'vitest';

import {
  evaluateQueuedReminderSchedule,
  isReminderDeadlineOpen,
  isSigningPageExpired,
  resolveSigningPageDeadline,
  summarizeReminderBatchRecords,
} from './reminder-scheduling';

const NOW = new Date('2026-12-06T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('isReminderDeadlineOpen', () => {
  it('treats a missing deadline as open (back-compat)', () => {
    expect(isReminderDeadlineOpen(null, NOW)).toBe(true);
    expect(isReminderDeadlineOpen(undefined, NOW)).toBe(true);
  });

  it('closes exactly at or after the deadline', () => {
    expect(isReminderDeadlineOpen(new Date(NOW.getTime() + HOUR), NOW)).toBe(true);
    expect(isReminderDeadlineOpen(new Date(NOW.getTime() - MINUTE), NOW)).toBe(false);
    expect(isReminderDeadlineOpen(new Date(NOW.getTime()), NOW)).toBe(false);
  });
});

describe('evaluateQueuedReminderSchedule', () => {
  const scheduledFor = new Date(NOW.getTime() - 2 * MINUTE);

  it('lets direct callers without a queued schedule through', () => {
    expect(
      evaluateQueuedReminderSchedule({
        scheduledFor: undefined,
        currentNextReminderAt: null,
        now: NOW,
      }),
    ).toEqual({ shouldSend: true });
  });

  it('stands down when the live schedule moved to a future slot after an extension/resend', () => {
    const decision = evaluateQueuedReminderSchedule({
      scheduledFor,
      currentNextReminderAt: new Date(NOW.getTime() + 5 * DAY),
      now: NOW,
    });

    expect(decision).toEqual({ shouldSend: false, reason: 'schedule-moved' });
  });

  it('stands down when the schedule the sweep saw was cleared by a competing claim', () => {
    const decision = evaluateQueuedReminderSchedule({
      scheduledFor,
      currentNextReminderAt: null,
      now: NOW,
    });

    expect(decision).toEqual({ shouldSend: false, reason: 'schedule-cleared' });
  });

  it('sends when the live schedule is still due', () => {
    expect(
      evaluateQueuedReminderSchedule({
        scheduledFor,
        currentNextReminderAt: new Date(NOW.getTime() - MINUTE),
        now: NOW,
      }),
    ).toEqual({ shouldSend: true });
  });

  it('honours an explicit requeue even when the cycle was re-armed to a future slot', () => {
    expect(
      evaluateQueuedReminderSchedule({
        scheduledFor,
        currentNextReminderAt: new Date(NOW.getTime() + 2 * DAY),
        now: NOW,
        isRequeue: true,
      }),
    ).toEqual({ shouldSend: true });
  });
});

describe('summarizeReminderBatchRecords', () => {
  it('counts terminal states and reports completion only when nothing is queued', () => {
    expect(
      summarizeReminderBatchRecords([
        { status: 'SENT' },
        { status: 'SENT' },
        { status: 'FAILED' },
        { status: 'SKIPPED' },
      ]),
    ).toEqual({
      total: 4,
      sentCount: 2,
      failedCount: 1,
      skippedCount: 1,
      isComplete: true,
    });

    expect(summarizeReminderBatchRecords([{ status: 'QUEUED' }, { status: 'SENT' }]).isComplete).toBe(false);
  });
});

describe('resolveSigningPageDeadline', () => {
  it('uses the token recipient own deadline for ordinary signers', () => {
    const recipient = {
      id: 1,
      role: 'SIGNER',
      signingStatus: 'NOT_SIGNED',
      expiresAt: new Date(NOW.getTime() - HOUR),
      signingOrder: null,
    };

    const deadline = resolveSigningPageDeadline({
      tokenRecipient: recipient,
      allRecipients: [recipient],
      now: NOW,
    });

    expect(isSigningPageExpired(deadline, NOW)).toBe(true);
  });

  it('reflects an extended later-step deadline for an assistant backup instead of the stale expired one', () => {
    const assistant = {
      id: 1,
      role: 'ASSISTANT',
      signingStatus: 'NOT_SIGNED',
      expiresAt: new Date(NOW.getTime() - HOUR),
      signingOrder: 1,
    };
    const laterSigner = {
      id: 2,
      role: 'SIGNER',
      signingStatus: 'NOT_SIGNED',
      // Admin extended the deadline long after the reminder snapshot.
      expiresAt: new Date(NOW.getTime() + 10 * DAY),
      signingOrder: 2,
    };

    const deadline = resolveSigningPageDeadline({
      tokenRecipient: assistant,
      allRecipients: [assistant, laterSigner],
      now: NOW,
    });

    expect(deadline?.getTime()).toBe(laterSigner.expiresAt.getTime());
    expect(isSigningPageExpired(deadline, NOW)).toBe(false);
  });

  it('reports expired when every actionable target deadline has lapsed', () => {
    const assistant = {
      id: 1,
      role: 'ASSISTANT',
      signingStatus: 'NOT_SIGNED',
      expiresAt: null,
      signingOrder: 1,
    };
    const laterSigner = {
      id: 2,
      role: 'SIGNER',
      signingStatus: 'NOT_SIGNED',
      expiresAt: new Date(NOW.getTime() - MINUTE),
      signingOrder: 2,
    };

    const deadline = resolveSigningPageDeadline({
      tokenRecipient: assistant,
      allRecipients: [assistant, laterSigner],
      now: NOW,
    });

    expect(isSigningPageExpired(deadline, NOW)).toBe(true);
  });

  it('returns no deadline when no actionable recipient has one set', () => {
    const assistant = {
      id: 1,
      role: 'ASSISTANT',
      signingStatus: 'NOT_SIGNED',
      expiresAt: null,
      signingOrder: null,
    };
    const tailSigner = {
      id: 2,
      role: 'SIGNER',
      signingStatus: 'NOT_SIGNED',
      expiresAt: null,
      signingOrder: null,
    };

    expect(
      resolveSigningPageDeadline({
        tokenRecipient: assistant,
        allRecipients: [assistant, tailSigner],
        now: NOW,
      }),
    ).toBeNull();
  });
});
