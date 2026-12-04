import { prisma } from '@documenso/prisma';

import { AppError, AppErrorCode } from '../../errors/app-error';
import type { TFolderType } from '../../types/folder-type';
import { FolderType } from '../../types/folder-type';
import { getTeamSettings } from '../team/get-team-settings';
import { lockFolderTreeForTeam } from './folder-tree-lock';

export interface CreateFolderOptions {
  userId: number;
  teamId: number;
  name: string;
  parentId?: string | null;
  type?: TFolderType;
}

export const createFolder = async ({
  userId,
  teamId,
  name,
  parentId,
  type = FolderType.DOCUMENT,
}: CreateFolderOptions) => {
  // This indirectly verifies whether the user has access to the team.
  const settings = await getTeamSettings({ userId, teamId });

  return await prisma.$transaction(async (tx) => {
    await lockFolderTreeForTeam(tx, teamId);

    if (parentId) {
      const parentFolder = await tx.folder.findFirst({
        where: {
          id: parentId,
          teamId,
        },
      });

      if (!parentFolder) {
        throw new AppError(AppErrorCode.NOT_FOUND, {
          message: 'Parent folder not found',
        });
      }

      if (parentFolder.type !== type) {
        throw new AppError(AppErrorCode.INVALID_BODY, {
          message: 'Parent folder type does not match the folder type',
        });
      }
    }

    return await tx.folder.create({
      data: {
        name,
        userId,
        teamId,
        parentId,
        type,
        visibility: settings.documentVisibility,
      },
    });
  });
};
