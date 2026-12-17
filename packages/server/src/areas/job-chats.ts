// The dispatcher answers for a job's chats without waiting: whether one exists, where it lives, what it is
// doing. So the newest few of each job's chats, and the chat a message job addresses, are kept held.

import type { Logger } from 'pino';
import type { ChatState } from '../chat-state.js';
import type { Job } from '../jobs/types.js';
import type { Roster } from '../roster.js';

/** A job's chats kept held, newest last; a job that spawns a chat per fire keeps this many. */
export const CHATS_HELD_PER_JOB = 20;

interface Pinning {
  pin(chatId: string): Promise<void>;
  unpin(chatId: string): void;
  onRow(listener: (row: { chatId: string; jobId: string | null }) => void): () => void;
}

export function holdJobChats(deps: {
  chatState: Pinning & Pick<ChatState, 'open'>;
  roster: Pick<Roster, 'newestOfJob'>;
  jobs: { list(): Job[] };
  logger: Pick<Logger, 'error'>;
}): () => void {
  const { chatState, roster, jobs, logger } = deps;
  const held = new Map<string, string[]>();
  const track = (jobId: string, chatId: string): void => {
    const chats = held.get(jobId) ?? [];
    if (chats.includes(chatId)) return;
    held.set(jobId, [...chats, chatId]);
    void chatState.pin(chatId);
    const [oldest] = chats.length >= CHATS_HELD_PER_JOB ? chats : [];
    if (oldest !== undefined) {
      chatState.unpin(oldest);
      held.set(jobId, held.get(jobId)!.slice(1));
    }
  };
  const stop = chatState.onRow((row) => {
    if (row.jobId !== null) track(row.jobId, row.chatId);
  });
  void (async () => {
    for (const job of jobs.list()) {
      if (job.action.type === 'message') await chatState.pin(job.action.chatId);
      for (const row of (await roster.newestOfJob(job.id, CHATS_HELD_PER_JOB)).reverse()) {
        track(job.id, row.chatId);
      }
    }
  })().catch((err) => logger.error({ err }, 'jobs: could not hold the chats of the jobs'));
  return stop;
}
