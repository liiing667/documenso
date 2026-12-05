import type { DocumentMeta, Envelope, Recipient } from '@prisma/client';
import { DocumentSigningOrder, DocumentStatus, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';

import { isTspEnvelope } from '../../types/signature-level';
import { isRecipientTurnBySigningOrder } from '../../utils/recipient-groups';
import { isReminderDeadlineOpen } from '../../utils/reminder-scheduling';

type ReminderRecipient = Pick<
  Recipient,
  'id' | 'role' | 'signingStatus' | 'sendStatus' | 'expiresAt' | 'signingOrder' | 'documentDeletedAt'
>;

type ReminderEnvelope = Pick<Envelope, 'status' | 'deletedAt' | 'signatureLevel'> & {
  documentMeta: Pick<DocumentMeta, 'signingOrder'> | null;
  recipients: Array<Pick<Recipient, 'id' | 'role' | 'signingStatus' | 'signingOrder'>>;
};

export type ReminderEligibilityReason =
  | 'recipient-signed-or-rejected'
  | 'recipient-not-sent'
  | 'recipient-cc'
  | 'recipient-removed'
  | 'recipient-expired'
  | 'envelope-not-pending'
  | 'envelope-deleted'
  | 'signing-order-not-turn';

export type ReminderEligibilityResult = { eligible: true } | { eligible: false; reason: ReminderEligibilityReason };

/**
 * Whether an automatic signing reminder may be sent to this recipient right
 * now, evaluated against the LATEST rows.
 *
 * The sweep query and the queued process job both call this: a reminder can
 * be queued long before it runs, and in between an admin may extend the
 * deadline, the signing order may advance, the recipient may be changed to a
 * CC/removed, or the envelope may be completed/cancelled. The schedule
 * (`nextReminderAt`) is only a trigger, never the authority for sending.
 */
export const evaluateRecipientReminderEligibility = ({
  recipient,
  envelope,
  now,
}: {
  recipient: ReminderRecipient;
  envelope: ReminderEnvelope;
  now: Date;
}): ReminderEligibilityResult => {
  if (recipient.signingStatus !== SigningStatus.NOT_SIGNED) {
    return { eligible: false, reason: 'recipient-signed-or-rejected' };
  }

  if (recipient.sendStatus !== SendStatus.SENT) {
    return { eligible: false, reason: 'recipient-not-sent' };
  }

  if (recipient.role === RecipientRole.CC) {
    return { eligible: false, reason: 'recipient-cc' };
  }

  if (recipient.documentDeletedAt) {
    return { eligible: false, reason: 'recipient-removed' };
  }

  if (!isReminderDeadlineOpen(recipient.expiresAt, now)) {
    return { eligible: false, reason: 'recipient-expired' };
  }

  if (envelope.status !== DocumentStatus.PENDING) {
    return { eligible: false, reason: 'envelope-not-pending' };
  }

  if (envelope.deletedAt) {
    return { eligible: false, reason: 'envelope-deleted' };
  }

  // Only the active signing step may be reminded. Later steps have either
  // not been emailed yet or are still blocked by an earlier signer.
  if (envelope.documentMeta?.signingOrder === DocumentSigningOrder.SEQUENTIAL) {
    const isTurn = isRecipientTurnBySigningOrder(envelope.recipients, recipient, {
      strictlySequential: isTspEnvelope(envelope),
    });

    if (!isTurn) {
      return { eligible: false, reason: 'signing-order-not-turn' };
    }
  }

  return { eligible: true };
};

/** Boolean shorthand for callers that only need the decision. */
export const isRecipientEligibleForReminder = (options: {
  recipient: ReminderRecipient;
  envelope: ReminderEnvelope;
  now: Date;
}): boolean => evaluateRecipientReminderEligibility(options).eligible;
