import { prisma } from '@documenso/prisma';
import { type RecipientRole, SigningStatus } from '@prisma/client';

export type UpdateRecipientOptions = {
  id: number;
  name: string | undefined;
  email: string | undefined;
  role: RecipientRole | undefined;
  expiresAt?: Date | null;
};

export const updateRecipient = async ({ id, name, email, role, expiresAt }: UpdateRecipientOptions) => {
  const recipient = await prisma.recipient.findFirstOrThrow({
    where: {
      id,
    },
  });

  if (recipient.signingStatus === SigningStatus.SIGNED) {
    throw new Error('Cannot update a recipient that has already signed.');
  }

  return await prisma.recipient.update({
    where: {
      id,
    },
    data: {
      name,
      email: email?.toLowerCase(),
      role,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    },
  });
};
