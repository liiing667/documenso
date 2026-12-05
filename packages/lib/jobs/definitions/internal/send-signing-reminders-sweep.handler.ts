import { dispatchSigningReminders } from '../../../server-only/recipient/dispatch-signing-reminders';
import type { JobRunIO } from '../../client/_internal/job';
import type { TSendSigningRemindersSweepJobDefinition } from './send-signing-reminders-sweep';

export const run = async ({ io }: { payload: TSendSigningRemindersSweepJobDefinition; io: JobRunIO }) => {
  const result = await dispatchSigningReminders({
    trigger: 'SWEEP',
    io,
  });

  io.logger.info(
    `Signing reminders sweep done: ${result.dueCount} due, ${result.eligibleCount} eligible, ${result.dispatchedCount} queued across ${result.batchIds.length} batch(es)`,
  );
};
