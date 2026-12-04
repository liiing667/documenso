import { describe, expect, it } from 'vitest';

import { collectFolderSubtreeIds, isFolderWithinSubtree } from './folder-tree';

describe('folder-tree', () => {
  const tree = [
    { id: 'root', parentId: null },
    { id: 'client', parentId: 'root' },
    { id: 'contracts', parentId: 'client' },
    { id: 'reports', parentId: 'contracts' },
    { id: 'archive', parentId: 'root' },
  ];

  it('collects the whole subtree including the root', () => {
    expect(collectFolderSubtreeIds(tree, 'client').sort()).toEqual(['client', 'contracts', 'reports']);
    expect(collectFolderSubtreeIds(tree, 'root').sort()).toEqual(['archive', 'client', 'contracts', 'reports', 'root']);
  });

  it('treats the folder itself and every descendant as an invalid move target', () => {
    expect(isFolderWithinSubtree(tree, 'client', 'client')).toBe(true);
    expect(isFolderWithinSubtree(tree, 'client', 'contracts')).toBe(true);
    expect(isFolderWithinSubtree(tree, 'client', 'reports')).toBe(true);
    // Moving into a sibling or an unrelated root stays valid.
    expect(isFolderWithinSubtree(tree, 'client', 'archive')).toBe(false);
    expect(isFolderWithinSubtree(tree, 'archive', 'client')).toBe(false);
  });

  it('terminates on a corrupted parent cycle instead of looping forever', () => {
    const cyclicTree = [
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
      { id: 'leaf', parentId: 'a' },
    ];

    expect(collectFolderSubtreeIds(cyclicTree, 'a').sort()).toEqual(['a', 'b', 'leaf']);
    expect(isFolderWithinSubtree(cyclicTree, 'a', 'b')).toBe(true);
  });

  it('returns only the requested root when the tree has no matching node', () => {
    expect(collectFolderSubtreeIds(tree, 'missing')).toEqual(['missing']);
  });
});
