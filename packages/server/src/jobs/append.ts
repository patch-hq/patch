// Which durable chat a `continue` fire lands in when more than one is possible:
// the generation an `append` job is on, and the chat another job already holds
// for the same subject (`shareKey`).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureChatId } from '@patch/wire/jobs';
import type { ChatStatusInfo } from '@patch/wire';
import { holdsWork } from '../chat-status.js';
import type { Job } from './types.js';

interface AppendState {
  generation: number;
  startedAt: number;
  lastFireAt: number;
  count: number;
}

export interface AppendOptions {
  dir: string;
  nowMs: () => number;
  chatStatus: (chatId: string) => ChatStatusInfo | undefined;
  /** Every job, whose chats a `shareKey` fire may join. */
  jobs: () => Job[];
  chatLive: (chatId: string) => boolean;
}

export class Append {
  constructor(private readonly o: AppendOptions) {}

  /**
   * The generation of an `append` job's durable chat this fire belongs to. After
   * the chat has been idle `idleTimeoutMs`, has lived `resetAfterMs`, has taken
   * `resetAfterMessages` fires or (`followActivity`) has finished its turn, a fire
   * moves to the next generation: a new chat id, leaving the old chat intact. Any
   * other mode is always 0.
   *
   * An unreadable state file throws: guessing would either append into a chat
   * that should have reset or reset one that should not.
   */
  generation(job: Job, keySlug: string | undefined): number {
    const q = job.queueing;
    if (q?.mode !== 'append') return 0;
    const now = this.o.nowMs();
    let state = this.read(job, keySlug);
    if (
      state === undefined ||
      (q.idleTimeoutMs !== undefined && now - state.lastFireAt >= q.idleTimeoutMs) ||
      (q.resetAfterMs !== undefined && now - state.startedAt >= q.resetAfterMs) ||
      (q.resetAfterMessages !== undefined && state.count >= q.resetAfterMessages) ||
      (q.followActivity === true && this.finished(job.id, keySlug, state))
    ) {
      state = {
        generation: state === undefined ? 0 : state.generation + 1,
        startedAt: now,
        lastFireAt: now,
        count: 0,
      };
    }
    state.lastFireAt = now;
    state.count += 1;
    this.write(job, keySlug, state);
    return state.generation;
  }

  /** The generation an append job is on now, before this fire may move it to the next. */
  stored(job: Job, keySlug: string | undefined): number {
    return job.queueing?.mode === 'append' ? (this.read(job, keySlug)?.generation ?? 0) : 0;
  }

  /** The existing chat of another job for this subject, the highest generation winning; `ambiguous` when different jobs tie. */
  sharedChat(
    keySlug: string,
    ownJobId: string,
  ): { chatId: string } | { ambiguous: string[] } | null {
    let best = -1;
    let bestIds: string[] = [];
    for (const [id, generation] of this.owners(keySlug, ownJobId)) {
      if (!this.o.chatLive(id)) continue;
      if (generation > best) {
        best = generation;
        bestIds = [id];
      } else if (generation === best) bestIds.push(id);
    }
    if (bestIds.length === 0) return null;
    if (bestIds.length > 1) return { ambiguous: bestIds };
    return { chatId: bestIds[0] as string };
  }

  /** The chats a `continue` fire may read: its own two nearest generations, and the other jobs' chats of the subject when shared. */
  chatsRead(job: Job, keySlug: string | undefined, shareKey: boolean): string[] {
    const generation = this.stored(job, keySlug);
    const own = [generation, generation + 1].map((g) => ensureChatId(job.id, keySlug, g));
    return shareKey && keySlug !== undefined
      ? [...own, ...this.owners(keySlug, job.id).map(([id]) => id)]
      : own;
  }

  /** The other jobs' chats of a subject, as [id, generation]: each job's chat of the subject at the generation it is on. */
  private owners(keySlug: string, ownJobId: string): Array<[string, number]> {
    return this.o
      .jobs()
      .filter((j) => j.id !== ownJobId && j.action.type === 'continue')
      .map((j) => {
        const generation = this.stored(j, keySlug);
        return [ensureChatId(j.id, keySlug, generation), generation];
      });
  }

  /** Has the current generation's chat finished its turn? An unknown chat cannot be vouched for, and splitting a running chat is worse than not. */
  private finished(jobId: string, keySlug: string | undefined, state: AppendState): boolean {
    const status = this.o.chatStatus(ensureChatId(jobId, keySlug, state.generation));
    return status !== undefined && !holdsWork(status);
  }

  private file(job: Job, keySlug: string | undefined): string {
    return join(this.o.dir, `${ensureChatId(job.id, keySlug)}.json`);
  }

  private read(job: Job, keySlug: string | undefined): AppendState | undefined {
    const file = this.file(job, keySlug);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as AppendState) : undefined;
  }

  private write(job: Job, keySlug: string | undefined, state: AppendState): void {
    const file = this.file(job, keySlug);
    if (!existsSync(this.o.dir)) mkdirSync(this.o.dir, { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), 'utf8');
    renameSync(tmp, file);
  }
}
