export type FolderTreeLink = {
  id: string;
  parentId: string | null;
};

/**
 * Maps each parent id (including `null` for root folders) to its direct child ids.
 */
export const buildFolderChildrenMap = (folders: readonly FolderTreeLink[]) => {
  const childrenById = new Map<string | null, string[]>();

  for (const folder of folders) {
    const children = childrenById.get(folder.parentId);

    if (children) {
      children.push(folder.id);
    } else {
      childrenById.set(folder.parentId, [folder.id]);
    }
  }

  return childrenById;
};

/**
 * Returns every folder id in the subtree rooted at `rootId`, including `rootId`.
 *
 * A visited set makes the walk terminate even if a corrupted tree contains a
 * parent cycle, so callers can use it for cycle detection and cascade cleanup.
 */
export const collectFolderSubtreeIds = (folders: readonly FolderTreeLink[], rootId: string): string[] => {
  const childrenById = buildFolderChildrenMap(folders);
  const subtreeIds: string[] = [];
  const visitedIds = new Set<string>();
  const pendingIds: string[] = [rootId];

  while (pendingIds.length > 0) {
    const folderId = pendingIds.pop();

    if (!folderId || visitedIds.has(folderId)) {
      continue;
    }

    visitedIds.add(folderId);
    subtreeIds.push(folderId);

    for (const childId of childrenById.get(folderId) ?? []) {
      if (!visitedIds.has(childId)) {
        pendingIds.push(childId);
      }
    }
  }

  return subtreeIds;
};

/**
 * Whether `candidateId` is the root itself or one of its descendants. Moving
 * `rootId` under `candidateId` would close a cycle in the parent tree.
 */
export const isFolderWithinSubtree = (
  folders: readonly FolderTreeLink[],
  rootId: string,
  candidateId: string,
): boolean => {
  return collectFolderSubtreeIds(folders, rootId).includes(candidateId);
};
