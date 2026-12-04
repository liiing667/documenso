import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { prisma } from '@documenso/prisma';

import { TEAM_DOCUMENT_VISIBILITY_MAP } from '../../constants/teams';
import { buildTeamWhereQuery, canAccessTeamDocument } from '../../utils/teams';
import { getTeamById } from '../team/get-team';
import { collectFolderSubtreeIds } from './folder-tree';
import { lockFolderTreeForTeam } from './folder-tree-lock';

export interface DeleteFolderOptions {
  userId: number;
  teamId: number;
  folderId: string;
}

export const deleteFolder = async ({ userId, teamId, folderId }: DeleteFolderOptions) => {
  const team = await getTeamById({ userId, teamId });

  const folder = await prisma.folder.findFirst({
    where: {
      id: folderId,
      team: buildTeamWhereQuery({
        teamId,
        userId,
      }),
      visibility: {
        in: TEAM_DOCUMENT_VISIBILITY_MAP[team.currentTeamRole],
      },
    },
  });

  if (!folder) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Folder not found',
    });
  }

  const hasPermission = canAccessTeamDocument(team.currentTeamRole, folder.visibility);

  if (!hasPermission) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, {
      message: 'You do not have permission to delete this folder',
    });
  }

  await prisma.$transaction(async (tx) => {
    await lockFolderTreeForTeam(tx, teamId);

    // A concurrent delete may already have removed the folder (and its tree).
    const currentFolder = await tx.folder.findFirst({
      where: {
        id: folder.id,
        teamId,
      },
      select: {
        id: true,
      },
    });

    if (!currentFolder) {
      throw new AppError(AppErrorCode.NOT_FOUND, {
        message: 'Folder not found',
      });
    }

    const teamFolders = await tx.folder.findMany({
      where: {
        teamId,
      },
      select: {
        id: true,
        parentId: true,
      },
    });

    const subtreeFolderIds = collectFolderSubtreeIds(teamFolders, folder.id);

    // Rehome every envelope (documents and templates) owned by the subtree to
    // the team root in the same transaction as the tree deletion. The foreign
    // key is ON DELETE SET NULL, but an explicit update makes document ownership
    // and the folder tree commit atomically and keeps the outcome independent of
    // cascade ordering under concurrent deletes.
    await tx.envelope.updateMany({
      where: {
        folderId: {
          in: subtreeFolderIds,
        },
      },
      data: {
        folderId: null,
      },
    });

    // Deleting the root cascades to every descendant folder via the
    // Folder_parentId_fkey ON DELETE CASCADE constraint.
    await tx.folder.delete({
      where: {
        id: folder.id,
      },
    });
  });

  return folder;
};
