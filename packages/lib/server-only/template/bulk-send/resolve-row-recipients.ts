import type { RecipientRole } from '@prisma/client';

import {
  getBulkSendEmailColumn,
  getBulkSendNameColumn,
  type TBulkSendCsvRow,
} from '../validate-bulk-send-csv';

export type TBulkSendTemplateRecipient = {
  id: number;
  email: string;
  name: string;
  role: RecipientRole;
  signingOrder: number | null;
};

/**
 * Build the recipient overrides for one CSV row. Blank CSV values fall back to
 * the template recipient's own email/name, matching the CSV template copy.
 */
export const resolveBulkSendRowRecipients = (
  row: TBulkSendCsvRow,
  templateRecipients: TBulkSendTemplateRecipient[],
) =>
  templateRecipients.map((recipient, index) => {
    return {
      id: recipient.id,
      email: row[getBulkSendEmailColumn(index)] || recipient.email,
      name: row[getBulkSendNameColumn(index)] || recipient.name,
      role: recipient.role,
      signingOrder: recipient.signingOrder,
    };
  });
