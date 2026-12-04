import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { prisma } from '@documenso/prisma';
import type { DocumentVisibility } from '@documenso/prisma/generated/types';

import { TEAM_DOCUMENT_VISIBILITY_MAP } from '../../constants/teams';
import { buildTeamWhereQuery } from '../../utils/teams';
import { getTeamById } from '../team/get-team';
import { isFolderWithinSubtree } from './folder-tree';
import { lockFolderTreeForTeam } from './folder-tree-lock';

export interface UpdateFolderOptions {
  userId: number;
  teamId: number;
  folderId: string;
  data: {
    parentId?: string | null;
    name?: string;
    visibility?: DocumentVisibility;
    pinned?: boolean;
  };
}

export const updateFolder = async ({ userId, teamId, folderId, data }: UpdateFolderOptions) => {
  const { parentId, name, visibility, pinned } = data;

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

  return await prisma.$transaction(async (tx) => {
    await lockFolderTreeForTeam(tx, teamId);

    // Re-read after acquiring the lock: a concurrent delete or move may have
    // removed or relocated the folder since the pre-transaction read.
    const currentFolder = await tx.folder.findFirst({
      where: {
        id: folderId,
        teamId,
        type: folder.type,
      },
      select: {
        id: true,
        parentId: true,
      },
    });

    if (!currentFolder) {
      throw new AppError(AppErrorCode.NOT_FOUND, {
        message: 'Folder not found',
      });
    }

    // `undefined` means the parent is unchanged (rename/pin/visibility updates).
    // `null` explicitly moves the folder back to the team root.
    if (parentId !== undefined && parentId !== null) {
      if (parentId === folderId) {
        throw new AppError(AppErrorCode.INVALID_REQUEST, {
          message: 'Cannot move a folder into itself',
          userMessage: 'A folder cannot be moved into itself.',
        });
      }

      const parentFolder = await tx.folder.findFirst({
        where: {
          id: parentId,
          teamId,
          type: folder.type,
        },
        select: {
          id: true,
        },
      });

      if (!parentFolder) {
        throw new AppError(AppErrorCode.NOT_FOUND, {
          message: 'Parent folder not found',
        });
      }

      // Validate against the tree as it exists under the lock. The target must
      // not be the moved folder or any of its descendants, otherwise the parent
      // links form a cycle and the subtree becomes unreachable from the root.
      const teamFolders = await tx.folder.findMany({
        where: {
          teamId,
          type: folder.type,
        },
        select: {
          id: true,
          parentId: true,
        },
      });

      if (isFolderWithinSubtree(teamFolders, folderId, parentId)) {
        throw new AppError(AppErrorCode.INVALID_REQUEST, {
          message: 'Cannot move a folder into its descendant',
          userMessage: 'A folder cannot be moved into its own subfolder.',
        });
      }
    }

    return await tx.folder.update({
      where: {
        id: folderId,
      },
      data: {
        name,
        visibility,
        parentId,
        pinned,
      },
    });
  });
};
