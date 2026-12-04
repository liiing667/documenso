import { prisma } from '@documenso/prisma';

import { AppError, AppErrorCode } from '../../../errors/app-error';
import { serializeBulkSendImport, type TBulkSendImportDto } from './bulk-send-import.types';

export type GetTemplateBulkSendImportOptions = {
  importId: string;
  userId: number;
  teamId: number;
};

/**
 * Load a bulk send import with its per-row results. Access is scoped to the
 * importing user and their team, matching the template routes.
 */
export const getTemplateBulkSendImport = async ({
  importId,
  userId,
  teamId,
}: GetTemplateBulkSendImportOptions): Promise<TBulkSendImportDto> => {
  const importRecord = await prisma.templateBulkSendImport.findFirst({
    where: {
      id: importId,
      userId,
      teamId,
    },
    include: {
      rows: true,
    },
  });

  if (!importRecord) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Bulk send import not found',
    });
  }

  return serializeBulkSendImport(importRecord);
};
