# Folder Tree Integrity

The document and template folders form one self-referential tree per team (`Folder.parentId`), and every envelope owns at most one folder (`Envelope.folderId`).

A folder move reparents the whole subtree; deleting a folder removes the subtree and returns its envelopes to the team root.

An example of a tree operation would be:

"Move `Contracts` (which contains `Master Agreement` and a `Reports` subfolder) into `Archive`; afterwards the folder list, the breadcrumb chain and the document list all show `Archive / Contracts / Reports`."

## Decisions

- Not allowing a folder to be moved into itself or into any of its descendants. Such a move closes a parent cycle and makes the subtree unreachable from the root list, so its documents disappear from the root queries (`folderId IS NULL`) and the breadcrumb walk can loop.
- Checking the cycle inside the move transaction against the tree as locked, not with a separate read-then-write walk. The check and the parent update are one critical section.
- Serializing all folder-tree mutations per team with a transaction-scoped Postgres advisory lock. Concurrent move/delete/create requests queue on the same key instead of validating against the same stale tree.
- Committing folder deletion and envelope rehoming in one transaction. The subtree's envelopes are explicitly updated to `folderId = null` before the root folder is deleted; the `ON DELETE CASCADE` folder self-relation and `ON DELETE SET NULL` envelope relation remain as the database-level backstop.
- Treating a concurrent delete of the target or moved folder as `NOT_FOUND` after acquiring the lock rather than as a successful no-op. The caller can surface "Folder not found" and refetch.
- Making the breadcrumb walk cycle-safe with a visited set and a depth cap, and stopping at the last resolvable ancestor when a parent is missing or outside the caller's visibility. A breadcrumb never links a folder that was not read successfully.
- Keeping the move picker a flat list of the current level but excluding the moved folder's whole loaded subtree. The server remains the authoritative cycle guard for direct tRPC/API calls and races.
- Not adding a database trigger or recursive constraint to reject cycles. Application-level locking and validation cover every write path (tRPC router only), and the existing foreign keys already prevent dangling parent/ownership references.
- Not repairing pre-existing cyclic data on read. Read paths stay side-effect free; the cycle-safe breadcrumb and root-scoped lists contain the damage until the data is corrected through the API.
