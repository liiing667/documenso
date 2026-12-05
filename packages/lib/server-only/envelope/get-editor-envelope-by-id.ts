import { getEnvelopeWhereInput } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { prisma } from '@documenso/prisma';
import type { EnvelopeType } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { canEditTeamDocument } from '../../utils/teams';
import type { EnvelopeIdOptions } from '../../utils/envelope';

export type GetEditorEnvelopeByIdOptions = {
  id: EnvelopeIdOptions;

  /**
   * The validated team ID.
   */
  userId: number;

  /**
   * The unvalidated team ID.
   */
  teamId: number;

  /**
   * The type of envelope to get.
   *
   * Set to null to bypass check.
   */
  type: EnvelopeType | null;

  /**
   * Enforce the shared edit authority (`canEditTeamDocument`) against the
   * freshly resolved team role. The app editor route enables this so a stale
   * client-side Edit entry can never open the editor after a downgrade or
   * removal. The embed presign authoring flow keeps its own token boundary.
   */
  assertEditPermission?: boolean;
};

export const getEditorEnvelopeById = async ({
  id,
  userId,
  teamId,
  type,
  assertEditPermission = false,
}: GetEditorEnvelopeByIdOptions) => {
  const { envelopeWhereInput, team } = await getEnvelopeWhereInput({
    id,
    userId,
    teamId,
    type,
  });

  const envelope = await prisma.envelope.findFirst({
    where: envelopeWhereInput,
    include: {
      envelopeItems: {
        include: {
          documentData: true,
        },
        orderBy: {
          order: 'asc',
        },
      },
      folder: true,
      documentMeta: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
      recipients: {
        orderBy: {
          id: 'asc',
        },
      },
      fields: true,
      contents: true,
      team: {
        select: {
          id: true,
          url: true,
          organisationId: true,
        },
      },
      directLink: {
        select: {
          directTemplateRecipientId: true,
          enabled: true,
          id: true,
          token: true,
        },
      },
      envelopeAttachments: {
        select: {
          id: true,
          type: true,
          label: true,
          data: true,
        },
      },
    },
  });

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Envelope could not be found',
    });
  }

  if (assertEditPermission) {
    const isOwner = envelope.userId === userId;
    const canEdit = canEditTeamDocument(team.currentTeamRole, envelope.visibility, isOwner);

    if (!canEdit) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message: 'You do not have permission to edit this document',
      });
    }
  }

  return {
    ...envelope,
    attachments: envelope.envelopeAttachments,
    user: {
      id: envelope.user.id,
      name: envelope.user.name || '',
      email: envelope.user.email,
    },
  };
};
