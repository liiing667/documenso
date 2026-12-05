/**
 * Pure decisions for signing reminder scheduling.
 *
 * The reminder queue stores the schedule it saw when it enqueued a job
 * (`scheduledFor`) and a snapshot of the recipient's deadline. Those values
 * are never authoritative at send time: an admin extension, a resend, an
 * order change or a role update can all move the live state before the job
 * runs. Every dispatch path funnels through the predicates here so the
 * sweep, the process job and the manual requeue agree.
 */

export const REMINDER_SKIP_REASON = {
  NOT_ELIGIBLE: 'not-eligible',
  SCHEDULE_MOVED: 'schedule-moved',
  SCHEDULE_CLEARED: 'schedule-cleared',
  DISTRIBUTION_MANUAL: 'distribution-manual',
  EMAIL_DISABLED: 'email-disabled',
  OWNER_DISABLED: 'owner-disabled',
  ADMIN_RULE_BLOCKED: 'admin-rule-blocked',
  ORG_EMAILS_DISABLED: 'org-emails-disabled',
  RATE_LIMITED: 'rate-limited',
  SEND_FAILED: 'send-failed',
} as const;

export type ReminderSkipReason = (typeof REMINDER_SKIP_REASON)[keyof typeof REMINDER_SKIP_REASON];

/**
 * Whether the recipient's signing window is still open at `now`.
 *
 * `null` / `undefined` means no deadline was ever set (back-compat for
 * envelopes sent before per-recipient expiration existed), so the window is
 * open. A concrete deadline equal to or before `now` is closed.
 */
export const isReminderDeadlineOpen = (expiresAt: Date | null | undefined, now: Date): boolean => {
  if (!expiresAt) {
    return true;
  }

  return new Date(expiresAt).getTime() > now.getTime();
};

export type QueuedReminderScheduleInput = {
  /** The `nextReminderAt` the sweep read when it queued the job. */
  scheduledFor: Date | null | undefined;
  /** The recipient's current `nextReminderAt` at execution time. */
  currentNextReminderAt: Date | null | undefined;
  now: Date;
  /**
   * A manual requeue is an explicit operator action and must not be stood
   * down by a recomputed cycle schedule; live eligibility still applies.
   */
  isRequeue?: boolean;
};

export type QueuedReminderScheduleDecision =
  | { shouldSend: true }
  | {
      shouldSend: false;
      reason: typeof REMINDER_SKIP_REASON.SCHEDULE_MOVED | typeof REMINDER_SKIP_REASON.SCHEDULE_CLEARED;
    };

/**
 * Decide whether a queued reminder job still represents a due schedule.
 *
 * A sweep job carries the due timestamp it was queued with. If the live
 * `nextReminderAt` has since moved to a future point (extension/resend/
 * settings change recomputed the cycle), the old queued run is stale and
 * must not send at the old point. If the schedule was cleared without a
 * replacement (another claim or a cycle stop), the queued run has nothing
 * to act on. Jobs triggered directly without a `scheduledFor` (tests and
 * the process endpoint) bypass this guard.
 */
export const evaluateQueuedReminderSchedule = ({
  scheduledFor,
  currentNextReminderAt,
  now,
  isRequeue = false,
}: QueuedReminderScheduleInput): QueuedReminderScheduleDecision => {
  if (isRequeue || !scheduledFor) {
    return { shouldSend: true };
  }

  if (currentNextReminderAt) {
    // The schedule was recomputed to a later slot. The old queued run must
    // not fire at the stale point.
    if (new Date(currentNextReminderAt).getTime() > now.getTime()) {
      return { shouldSend: false, reason: REMINDER_SKIP_REASON.SCHEDULE_MOVED };
    }

    return { shouldSend: true };
  }

  // The schedule the sweep saw has been cleared. A competing claim or a
  // cycle stop already handled it.
  return { shouldSend: false, reason: REMINDER_SKIP_REASON.SCHEDULE_CLEARED };
};

export type ReminderBatchRecordStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED';

export type ReminderBatchCounts = {
  total: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  isComplete: boolean;
};

/** Aggregate the terminal state of a batch's records for the records page. */
export const summarizeReminderBatchRecords = (
  records: Array<{ status: ReminderBatchRecordStatus }>,
): ReminderBatchCounts => {
  const counts: ReminderBatchCounts = {
    total: records.length,
    sentCount: 0,
    failedCount: 0,
    skippedCount: 0,
    isComplete: true,
  };

  for (const record of records) {
    if (record.status === 'SENT') {
      counts.sentCount += 1;
    } else if (record.status === 'FAILED') {
      counts.failedCount += 1;
    } else if (record.status === 'SKIPPED') {
      counts.skippedCount += 1;
    } else {
      counts.isComplete = false;
    }
  }

  return counts;
};

export type SigningPageRecipientState = {
  id: number;
  role: string;
  signingStatus: string;
  expiresAt: Date | null;
  signingOrder: number | null;
};

/**
 * The deadline that gates the direct signing link for the token holder.
 *
 * Ordinary signers are gated by their own `expiresAt`. An assistant
 * (backup/helper) may fill non-signature fields belonging to recipients in
 * later signing steps, so the page must reflect the LATEST deadline of the
 * recipients they act for rather than a snapshot from when the reminder was
 * created. We return the earliest still-pending target deadline; if every
 * actionable target has lapsed the page is expired.
 *
 * This is a pure projection of live rows; callers pass fresh Prisma data.
 */
export const resolveSigningPageDeadline = ({
  tokenRecipient,
  allRecipients,
  now,
}: {
  tokenRecipient: SigningPageRecipientState;
  allRecipients: SigningPageRecipientState[];
  now: Date;
}): Date | null => {
  if (tokenRecipient.role !== 'ASSISTANT') {
    return tokenRecipient.expiresAt;
  }

  const isCc = (recipient: SigningPageRecipientState) => recipient.role === 'CC';

  const isLaterStep = (candidate: SigningPageRecipientState): boolean => {
    if (candidate.id === tokenRecipient.id) {
      return true;
    }

    if (isCc(candidate) || candidate.signingStatus === 'SIGNED' || candidate.signingStatus === 'REJECTED') {
      return false;
    }

    // Mirrors getLaterSigningStepRecipientsWhereInput: explicit orders
    // strictly greater, or null-ordered recipients treated as the tail.
    if (tokenRecipient.signingOrder === null || tokenRecipient.signingOrder === undefined) {
      return candidate.signingOrder === null && candidate.id > tokenRecipient.id;
    }

    return candidate.signingOrder !== null && candidate.signingOrder > tokenRecipient.signingOrder;
  };

  const actionable = allRecipients.filter((recipient) => isLaterStep(recipient));
  const deadlines = actionable
    .map((recipient) => recipient.expiresAt)
    .filter((expiresAt): expiresAt is Date => Boolean(expiresAt))
    .map((expiresAt) => new Date(expiresAt).getTime());

  if (deadlines.length === 0) {
    // No deadline is set on any actionable target: no expiration gate.
    return null;
  }

  const earliest = new Date(Math.min(...deadlines));

  // If the earliest target deadline has passed but a later one is open, the
  // assistant still has an actionable window for the later target; report
  // the earliest OPEN deadline so the page does not redirect to expired
  // based on a stale/earlier target.
  const openDeadlines = deadlines.filter((timestamp) => timestamp > now.getTime());

  if (openDeadlines.length > 0) {
    return new Date(Math.min(...openDeadlines));
  }

  return earliest;
};

/** Whether the direct signing page should render the expired state. */
export const isSigningPageExpired = (deadline: Date | null, now: Date): boolean =>
  Boolean(deadline && deadline.getTime() <= now.getTime());
