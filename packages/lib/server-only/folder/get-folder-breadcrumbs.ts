import { prisma } from '@documenso/prisma';
import { type Folder, TeamMemberRole } from '@prisma/client';
import { match } from 'ts-pattern';

import { DocumentVisibility } from '../../types/document-visibility';
import type { TFolderType } from '../../types/folder-type';
import { getTeamById } from '../team/get-team';

export interface GetFolderBreadcrumbsOptions {
  userId: number;
  teamId: number;
  folderId: string;
  type?: TFolderType;
}

// Safety bound for corrupted parent chains. Real folder trees are far smaller;
// the visited set below is the primary cycle guard.
const MAX_BREADCRUMB_DEPTH = 100;

export const getFolderBreadcrumbs = async ({ userId, teamId, folderId, type }: GetFolderBreadcrumbsOptions) => {
  const team = await getTeamById({ userId, teamId });

  const visibilityFilters = match(team.currentTeamRole)
    .with(TeamMemberRole.ADMIN, () => ({
      visibility: {
        in: [DocumentVisibility.EVERYONE, DocumentVisibility.MANAGER_AND_ABOVE, DocumentVisibility.ADMIN],
      },
    }))
    .with(TeamMemberRole.MANAGER, () => ({
      visibility: {
        in: [DocumentVisibility.EVERYONE, DocumentVisibility.MANAGER_AND_ABOVE],
      },
    }))
    .otherwise(() => ({ visibility: DocumentVisibility.EVERYONE }));

  const whereClause = (folderId: string) => ({
    id: folderId,
    ...(type ? { type } : {}),
    OR: [
      { teamId, ...visibilityFilters },
      { userId, teamId },
    ],
  });

  const breadcrumbs: Folder[] = [];
  const visitedFolderIds = new Set<string>();
  let currentFolderId: string | null = folderId;
  let depth = 0;

  while (currentFolderId && !visitedFolderIds.has(currentFolderId) && depth < MAX_BREADCRUMB_DEPTH) {
    visitedFolderIds.add(currentFolderId);
    depth += 1;

    const currentFolder = await prisma.folder.findFirst({
      where: whereClause(currentFolderId),
    });

    // The folder was deleted concurrently or is outside the caller's visibility;
    // stop at the last resolvable ancestor instead of linking a missing node.
    if (!currentFolder) {
      break;
    }

    breadcrumbs.unshift(currentFolder);
    currentFolderId = currentFolder.parentId;
  }

  return breadcrumbs;
};
