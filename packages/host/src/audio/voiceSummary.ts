// The summary of a chat's older history in a call's start context (spec/07 §
// Keeping voice and text as one conversation): everything in the chat before
// its last messages, written up by a small job (spec/02 § Small jobs) and kept
// ready on disk beside the chat, so a call has it at second 0 and never waits
// on it.
//
// The host refreshes it after a turn a person started ends on a chat that is
// likely to be called (active, and pinned, the Manager, or called in the last 7 days),
// debounced so a burst of turns makes one job, and only when the chat has grown
// beyond what the stored summary covers. Any other chat gets its summary
// written when a call starts on it, and that call waits only if none exists.
// A failed job is logged at error level and the stored summary stays as it was.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { sdkCredential, type SdkBackend } from '../sdkBackend.js';
import type { RunOnAccountWithCredit } from '../accountFailover.js';
import { runSmallJob } from '../smallJobModels.js';
import type { StartMessage } from './voiceAgent.js';

/** Abort a hung job so it never leaks a warm SDK query. */
const SUMMARY_TIMEOUT_MS = 30_000;

/** The most of the earlier chat given to the job, newest kept: a long chat's start matters least. */
export const SUMMARY_INPUT_CHARS = 60_000;

/** The longest one message is shown to the job. */
const PER_MESSAGE_CHARS = 3_000;

/** A turn ending starts this wait; another turn ending inside it restarts it, so a burst makes one job. */
export const SUMMARY_DEBOUNCE_MS = 60_000;

/** A chat called within this long ago is kept ready, like a pinned one. */
export const SUMMARY_CALLED_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;

export function summaryPrompt(earlier: StartMessage[]): string {
  const lines: string[] = [];
  let used = 0;
  for (let i = earlier.length - 1; i >= 0; i--) {
    const m = earlier[i]!;
    const flat = m.text.replace(/\s+/g, ' ').trim();
    const text = flat.length > PER_MESSAGE_CHARS ? `${flat.slice(0, PER_MESSAGE_CHARS)}…` : flat;
    const line = `${m.role === 'user' ? 'User' : 'Agent'}: ${text}`;
    if (used + line.length > SUMMARY_INPUT_CHARS) break;
    used += line.length;
    lines.push(line);
  }
  lines.reverse();
  return [
    'Below is the earlier part of a chat between a user and an agent. A voice assistant is about',
    'to talk to the user about this chat and needs to be caught up. Write the catch-up: what the',
    'chat is for, the decisions made, what has been done, what is in progress and what is still',
    'open. Plain sentences, no markdown, at most 200 words. Say only what the chat shows.',
    '',
    ...(lines.length < earlier.length ? ['(The oldest messages are left out.)'] : []),
    ...lines,
  ].join('\n');
}

/** What the small job returns: the text and what Claude Code says the run cost. */
export interface WrittenSummary {
  text: string;
  costUsd: number | null;
}

/** Write the summary of `earlier` with a small job. Rejects when no account or model could run it. */
export function makeSummaryWriter(opts: {
  sdkBackend: SdkBackend;
  runOnAccountWithCredit: RunOnAccountWithCredit;
  smallJobModels: () => readonly string[];
  /** The folder the job runs in. */
  folderOf: (chatId: string) => string;
  logger?: Logger;
}): (chatId: string, earlier: StartMessage[]) => Promise<WrittenSummary> {
  return async (chatId, earlier) => {
    const written = await runSmallJob(
      opts,
      `voice summary ${chatId}`,
      async (accessToken, model, bedrock) => {
        const abortController = new AbortController();
        const timer = setTimeout(() => abortController.abort(), SUMMARY_TIMEOUT_MS);
        try {
          let finalText = '';
          let deltaText = '';
          let costUsd: number | null = null;
          for await (const env of opts.sdkBackend.run({
            prompt: summaryPrompt(earlier),
            inferenceProfile: 'classifier',
            cwd: opts.folderOf(chatId),
            resumeSessionId: undefined,
            abortController,
            ...sdkCredential({ accessToken, bedrock }),
            model,
            permissionMode: 'bypassPermissions',
            onResultCost: (usd) => {
              costUsd = (costUsd ?? 0) + usd;
            },
          })) {
            if (env.type === 'assistant' && env.content) finalText += env.content;
            else if (env.type === 'assistant_delta' && env.content) deltaText += env.content;
            else if (env.type === 'error') {
              throw new Error(env.errorMessage ?? 'voice summary: SDK error envelope');
            }
          }
          const out = (finalText !== '' ? finalText : deltaText).trim();
          if (out === '') throw new Error('the model wrote nothing');
          return { text: out, costUsd } satisfies WrittenSummary;
        } finally {
          clearTimeout(timer);
        }
      },
    );
    if (written === null) throw new Error('no account could run the voice summary');
    return written;
  };
}

/**
 * A chat's stored summary, at `<chatDir>/voice-summary.json`. `earlierCount`
 * and `lastAt` say which messages it covers: the count of messages before the
 * recent window, and the time of the last of them.
 */
export interface StoredSummary {
  text: string;
  earlierCount: number;
  lastAt: number;
  writtenAt: number;
}

const SUMMARY_FILE = 'voice-summary.json';

export interface VoiceSummariesDeps {
  /** The chat's on-disk directory. */
  dirForChat(chatId: string): string;
  /** True while the chat is active: on this host, not hidden, not archived. */
  isActive(chatId: string): boolean;
  /** True for a chat likely to be called: pinned, the Manager, or called in the last 7 days. */
  isLikelyCalled(chatId: string): boolean;
  /** The chat's messages before the recent window, oldest first. */
  earlier(chatId: string): StartMessage[];
  write(chatId: string, earlier: StartMessage[]): Promise<WrittenSummary>;
  logger: Logger;
  now?: () => number;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
}

export interface VoiceSummaries {
  /**
   * An agent turn ended on the chat: refresh its summary after the debounce,
   * but only when a person started the turn. Loop wakes, jobs, hooks and other
   * agents' sends do not refresh; such a chat's summary is written when a call
   * starts.
   */
  turnEnded(chatId: string, startedByPerson: boolean): void;
  /**
   * A call is starting on the chat: its stored summary, or when none exists
   * the one written now (the call waits for it). Null when the chat has no
   * earlier messages or the write failed (logged at error).
   */
  forCall(chatId: string): Promise<string | null>;
  /** Stop every pending refresh (host shutdown). */
  stop(): void;
}

export function createVoiceSummaries(deps: VoiceSummariesDeps): VoiceSummaries {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t));
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<void>>();
  /** A turn ended while a job was running: go again once it is done. */
  const again = new Set<string>();

  const fileOf = (chatId: string): string => join(deps.dirForChat(chatId), SUMMARY_FILE);

  /**
   * The summary is re-derivable, so an unreadable file is logged loudly and
   * treated as none (the next refresh rewrites it); it never fails a call.
   */
  function readStored(chatId: string): StoredSummary | null {
    const path = fileOf(chatId);
    if (!existsSync(path)) return null;
    try {
      const s = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredSummary>;
      if (
        typeof s.text !== 'string' ||
        s.text === '' ||
        typeof s.earlierCount !== 'number' ||
        typeof s.lastAt !== 'number' ||
        typeof s.writtenAt !== 'number'
      ) {
        throw new Error('the file is not a stored summary');
      }
      return s as StoredSummary;
    } catch (err) {
      deps.logger.error(
        { chatId, err: (err as Error).message },
        'voice summary: the stored summary is unreadable, treating the chat as having none',
      );
      return null;
    }
  }

  function persist(chatId: string, s: StoredSummary): void {
    const dir = deps.dirForChat(chatId);
    mkdirSync(dir, { recursive: true });
    const path = fileOf(chatId);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), 'utf8');
    renameSync(tmp, path);
  }

  /** Write and store the summary of `earlier`; logs how long it took and what it cost. */
  async function write(
    chatId: string,
    earlier: StartMessage[],
    trigger: 'turn' | 'call',
  ): Promise<void> {
    const lastAt = earlier[earlier.length - 1]!.at;
    const startedAt = now();
    try {
      const written = await deps.write(chatId, earlier);
      persist(chatId, {
        text: written.text,
        earlierCount: earlier.length,
        lastAt,
        writtenAt: now(),
      });
      deps.logger.info(
        {
          chatId,
          trigger,
          ms: now() - startedAt,
          chars: written.text.length,
          messages: earlier.length,
          costUsd: written.costUsd,
        },
        'voice summary: refreshed',
      );
    } catch (err) {
      deps.logger.error(
        { chatId, trigger, ms: now() - startedAt, err: (err as Error).message },
        'voice summary: could not refresh, the stored summary stays as it was',
      );
    }
  }

  async function refresh(chatId: string): Promise<void> {
    if (running.has(chatId)) {
      again.add(chatId);
      return;
    }
    if (!deps.isActive(chatId) || !deps.isLikelyCalled(chatId)) return;
    const earlier = deps.earlier(chatId);
    if (earlier.length === 0) return;
    const lastAt = earlier[earlier.length - 1]!.at;
    const stored = readStored(chatId);
    if (stored && stored.earlierCount === earlier.length && stored.lastAt === lastAt) return;
    const job = write(chatId, earlier, 'turn');
    running.set(chatId, job);
    try {
      await job;
    } finally {
      running.delete(chatId);
      if (again.delete(chatId)) schedule(chatId);
    }
  }

  function schedule(chatId: string): void {
    const prior = timers.get(chatId);
    if (prior) clearTimer(prior);
    const t = setTimer(() => {
      timers.delete(chatId);
      void refresh(chatId);
    }, SUMMARY_DEBOUNCE_MS);
    t.unref?.();
    timers.set(chatId, t);
  }

  return {
    turnEnded(chatId, startedByPerson) {
      if (!startedByPerson) return;
      // Only chats likely to be called are kept ready; the rest are written when a call starts.
      if (!deps.isActive(chatId) || !deps.isLikelyCalled(chatId)) return;
      schedule(chatId);
    },
    async forCall(chatId) {
      const stored = readStored(chatId);
      if (stored) return stored.text;
      // A refresh already writing it: wait for that one rather than start a second.
      const inFlight = running.get(chatId);
      if (inFlight) {
        await inFlight;
        return readStored(chatId)?.text ?? null;
      }
      const earlier = deps.earlier(chatId);
      if (earlier.length === 0) return null;
      const job = write(chatId, earlier, 'call');
      running.set(chatId, job);
      try {
        await job;
      } finally {
        running.delete(chatId);
      }
      return readStored(chatId)?.text ?? null;
    },
    stop() {
      for (const t of timers.values()) clearTimer(t);
      timers.clear();
    },
  };
}
