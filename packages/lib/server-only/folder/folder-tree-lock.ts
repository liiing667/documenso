import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { Prisma } from '@prisma/client';

// Shorter than the 10s interactive transaction timeout (packages/prisma/index.ts),
// so a request queued behind a slow tree operation fails fast instead of hitting
// the transaction timeout with a generic 500.
const FOLDER_TREE_LOCK_TIMEOUT = '5s';

const POSTGRES_LOCK_NOT_AVAILABLE = '55P03';

// Fixed namespace for the two-key advisory lock. Any value outside team ids works;
// this keeps folder-tree locks separate from other advisory-lock users.
const FOLDER_TREE_LOCK_NAMESPACE = 0x464c4452; // "FLDR"

/**
 * Serializes folder-tree mutations (create/move/delete) for one team until the
 * surrounding transaction commits or rolls back.
 *
 * The cycle check and the parent write must be one critical section: without the
 * lock two concurrent moves can both validate against the same tree and each
 * commit a parent link that closes a cycle.
 *
 * Must be the first lock acquired in the transaction.
 */
export const lockFolderTreeForTeam = async (tx: Prisma.TransactionClient, teamId: number): Promise<void> => {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${FOLDER_TREE_LOCK_TIMEOUT}, true)`;

  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(${teamId}::int, ${FOLDER_TREE_LOCK_NAMESPACE}::int)
  `.catch((error: unknown) => {
    const isLockTimeout =
      error instanceof Prisma.PrismaClientKnownRequestError && error.meta?.code === POSTGRES_LOCK_NOT_AVAILABLE;

    if (isLockTimeout) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, {
        message: 'The folder tree is being updated by another request, please try again',
        statusCode: 409,
      });
    }

    throw error;
  });
};
