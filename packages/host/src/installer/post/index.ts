// The steps after an install has taken: skill, CLI, sandbox, cleanup. Each runs on its own,
// its outcome goes into the update record, and none of them changes the install's exit status:
// the host works without any of them, so a failure here is reported, never a reason to
// undo a good update.

import type { InstallerIo } from '../types.js';
import { updateRecord } from '../../update/record.js';
import { installerLog } from '../runLog.js';
import { cliTask } from './cli.js';
import { pruneTask } from './prune.js';
import { sandboxTask } from './sandbox.js';
import { skillTask } from './skill.js';
import type { PostContext, PostTask } from './types.js';

export type { PostContext } from './types.js';

const TASKS: readonly PostTask[] = [skillTask, cliTask, sandboxTask, pruneTask];

/** Run every task, tell the person what failed, and record each outcome. Returns the failed ids. */
export async function runPostTasks(ctx: PostContext, io: InstallerIo): Promise<string[]> {
  const tasks: Record<string, { ok: boolean; message?: string; at: number }> = {};
  for (const task of TASKS) {
    if (ctx.skip?.includes(task.id)) continue;
    try {
      await task.run(ctx);
      tasks[task.id] = { ok: true, at: Date.now() };
    } catch (err) {
      const message = (err as Error).message;
      io.err(`patch install: ${task.id} failed — ${message}`);
      tasks[task.id] = { ok: false, message, at: Date.now() };
    }
  }
  await updateRecord(ctx.patchHome, installerLog, (rec) => ({
    ...rec,
    tasks: { ...rec.tasks, ...tasks },
  }));
  return Object.entries(tasks)
    .filter(([, t]) => !t.ok)
    .map(([id]) => id);
}
