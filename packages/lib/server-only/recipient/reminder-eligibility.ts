import type { DocumentMeta, Envelope, Recipient } from '@prisma/client';
import { DocumentSigningOrder, DocumentStatus, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';

import { isTspEnvelope } from '../../types/signature-level';
import { isRecipientTurnBySigningOrder } from '../../utils/recipient-groups';

type ReminderRecipient = Pick<
  Recipient,
  'id' | 'role' | 'signingStatus' | 'sendStatus' | 'expiresAt' | 'signingOrder'
>;

type ReminderEnvelope = Pick<Envelope, 'status' | 'deletedAt' | 'signatureLevel'> & {
  documentMeta: Pick<DocumentMeta, 'signingOrder'> | null;
  recipients: Array<Pick<Recipient, 'id' | 'role' | 'signingStatus' | 'signingOrder'>>;
};

/**
 * Whether an automatic signing reminder may be sent to this recipient right now.
 *
 * The caller must pass the recipient and envelope as they are at dispatch time.
 * A queued reminder can run after the recipient was rescheduled, had their role
 * changed, or lost their signing window, so the schedule alone is not enough.
 */
export const isRecipientEligibleForReminder = ({
  recipient,
  envelope,
  now,
}: {
  recipient: ReminderRecipient;
  envelope: ReminderEnvelope;
  now: Date;
}) => {
  if (recipient.signingStatus !== SigningStatus.NOT_SIGNED) {
    return false;
  }

  if (recipient.sendStatus !== SendStatus.SENT) {
    return false;
  }

  if (recipient.role === RecipientRole.CC) {
    return false;
  }

  if (recipient.expiresAt && recipient.expiresAt <= now) {
    return false;
  }

  if (envelope.status !== DocumentStatus.PENDING || envelope.deletedAt) {
    return false;
  }

  // Only the active step may be reminded. Later steps have either not been
  // emailed yet or are still blocked by an earlier signer.
  if (envelope.documentMeta?.signingOrder === DocumentSigningOrder.SEQUENTIAL) {
    return isRecipientTurnBySigningOrder(envelope.recipients, recipient, {
      strictlySequential: isTspEnvelope(envelope),
    });
  }

  return true;
};
