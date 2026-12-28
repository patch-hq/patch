// A page's data and what is done on it (spec/14 § Artifacts — Live data). The agent keeps the data
// in a JSON file of its own beside the page, so changing what a page shows never publishes the page
// again: the host sends the file here, and every open copy is told at once.
//
// What the user does comes back by the two MCP Apps requests. `ui/update-model-context` is the
// state of the page: only the latest is kept, and it wakes nobody. `ui/message` is an action the
// surface sends for the page (`POST .../action`; a page an older surface shows sends it itself), one the page declares worth waking the agent for: the agent is given it, with the latest state, once the
// taps have stopped for a moment, so a burst of them is one turn.
//
// NO FALLBACK: a malformed file throws, and nothing leaves the store until a host took it.

import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const MAX_DATA_BYTES = 1024 * 1024;
/** One request from a page. */
export const MAX_REQUEST_BYTES = 128 * 1024;
const CONTEXT_MAX_CHARS = 64_000;
const MESSAGE_MAX_CHARS = 4000;
const MAX_WAITING = 200;
/** Ids kept to tell a message sent twice from a new one. */
const KEPT_IDS = 1000;
/** The agent is woken when the page has been still this long, and at the latest this long after the first action. */
export const SETTLE_MS = 3_000;
export const SETTLE_MAX_MS = 15_000;

/** One thing the user did on a page. */
export const PageAction = z.object({
  id: z.string().min(1).max(64),
  /** When it was done, by the page's own clock, with its offset. */
  at: z.string().datetime({ offset: true }),
  text: z.string().min(1).max(MESSAGE_MAX_CHARS),
});
export type PageAction = z.infer<typeof PageAction>;

/** What a page may ask, in MCP Apps' own shapes. */
export const PageRequest = z.discriminatedUnion('method', [
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.string().min(1).max(64),
    method: z.literal('ui/message'),
    params: z.object({
      role: z.literal('user'),
      content: z
        .array(
          z.object({ type: z.literal('text'), text: z.string().min(1).max(MESSAGE_MAX_CHARS) }),
        )
        .length(1),
      _meta: z.object({ at: z.string().datetime({ offset: true }) }),
    }),
  }),
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.string().min(1).max(64),
    method: z.literal('ui/update-model-context'),
    params: z.object({
      structuredContent: z
        .record(z.unknown())
        .refine((c) => JSON.stringify(c).length <= CONTEXT_MAX_CHARS, {
          message: `the page's state is over ${CONTEXT_MAX_CHARS} characters`,
        }),
    }),
  }),
]);
export type PageRequest = z.infer<typeof PageRequest>;

export interface ArtifactData {
  /** Moves on every change; 0 for a page that has never been given data. */
  rev: number;
  data: unknown;
}

const Waiting = z.object({
  messages: z.array(PageAction),
  ids: z.array(z.string()),
  context: z.record(z.unknown()).nullable(),
  /** The agent has not been given `context` yet. */
  contextNew: z.boolean(),
});
type Waiting = z.infer<typeof Waiting>;

/** What one hand-over gives the agent. */
export interface Handover {
  messages: readonly PageAction[];
  /** The page's state, when it has changed since the last hand-over. */
  context: Record<string, unknown> | null;
}

export type LiveEvent = 'data' | 'saved';

export interface ArtifactLiveDeps {
  artifactsDir: string;
  /** Hands the chat's host a message; false when no host could take it. */
  deliver: (chatId: string, artifactId: string, given: Handover) => Promise<boolean>;
  /** Tells the chat its page's data file cannot be read. */
  tellBroken: (chatId: string, artifactId: string, why: string) => Promise<boolean>;
  onError: (err: Error, chatId: string, artifactId: string) => void;
  settleMs?: number;
}

export class TooManyMessagesError extends Error {
  override readonly name = 'TooManyMessagesError';
}

function writeDurably(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(value), 'utf8');
  renameSync(`${file}.tmp`, file);
}

export class ArtifactLive {
  private readonly listeners = new Map<string, Set<(e: LiveEvent) => void>>();
  /** Pages whose agent is about to be woken, and since when. */
  private readonly settling = new Map<string, { timer: NodeJS.Timeout; since: number }>();
  /** One delivery at a time for a page, so what is done on it keeps its order. */
  private readonly sending = new Map<string, Promise<void>>();

  constructor(private readonly deps: ArtifactLiveDeps) {}

  private file(chatId: string, artifactId: string, kind: 'data' | 'actions'): string {
    return join(this.deps.artifactsDir, chatId, `${artifactId}.${kind}.json`);
  }

  // --- data ------------------------------------------------------------------

  data(chatId: string, artifactId: string): ArtifactData {
    const f = this.file(chatId, artifactId, 'data');
    if (!existsSync(f)) return { rev: 0, data: null };
    return JSON.parse(readFileSync(f, 'utf8')) as ArtifactData;
  }

  /** The new rev; the same data again changes nothing. */
  setData(chatId: string, artifactId: string, data: unknown): number {
    const was = this.data(chatId, artifactId);
    if (was.rev > 0 && JSON.stringify(was.data) === JSON.stringify(data)) return was.rev;
    const rev = was.rev + 1;
    writeDurably(this.file(chatId, artifactId, 'data'), { rev, data });
    this.tell(chatId, artifactId, 'data');
    return rev;
  }

  async dataBroken(chatId: string, artifactId: string, why: string): Promise<void> {
    if (!(await this.deps.tellBroken(chatId, artifactId, why))) {
      throw new Error(`no host could take the message for chat ${chatId}`);
    }
  }

  // --- open copies -------------------------------------------------------------

  listen(chatId: string, artifactId: string, fn: (e: LiveEvent) => void): () => void {
    const key = `${chatId}/${artifactId}`;
    const set = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, set.add(fn));
    return () => {
      set.delete(fn);
      if (set.size === 0 && this.listeners.get(key) === set) this.listeners.delete(key);
    };
  }

  tell(chatId: string, artifactId: string, e: LiveEvent): void {
    for (const fn of [...(this.listeners.get(`${chatId}/${artifactId}`) ?? [])]) fn(e);
  }

  // --- what is done on the page ------------------------------------------------

  private waiting(chatId: string, artifactId: string): Waiting {
    const f = this.file(chatId, artifactId, 'actions');
    if (!existsSync(f)) return { messages: [], ids: [], context: null, contextNew: false };
    return Waiting.parse(JSON.parse(readFileSync(f, 'utf8')));
  }

  /** The page's state: only the latest is kept, and it wakes nobody. */
  keepContext(chatId: string, artifactId: string, context: Record<string, unknown>): void {
    const w = this.waiting(chatId, artifactId);
    if (JSON.stringify(context) === JSON.stringify(w.context)) return;
    writeDurably(this.file(chatId, artifactId, 'actions'), { ...w, context, contextNew: true });
  }

  /** Keeps an action before answering, and starts, or restarts, the wait to wake the agent. */
  takeAction(chatId: string, artifactId: string, action: PageAction): void {
    const w = this.waiting(chatId, artifactId);
    if (!w.ids.includes(action.id)) {
      if (w.messages.length >= MAX_WAITING) {
        throw new TooManyMessagesError(`${MAX_WAITING} actions are already waiting for the agent`);
      }
      writeDurably(this.file(chatId, artifactId, 'actions'), {
        ...w,
        messages: [...w.messages, action],
        ids: [...w.ids, action.id].slice(-KEPT_IDS),
      });
    }
    this.settle(chatId, artifactId);
  }

  private settle(chatId: string, artifactId: string): void {
    const key = `${chatId}/${artifactId}`;
    const was = this.settling.get(key);
    clearTimeout(was?.timer);
    const since = was?.since ?? Date.now();
    const still = this.deps.settleMs ?? SETTLE_MS;
    const timer = setTimeout(
      () => {
        this.settling.delete(key);
        void this.report(chatId, artifactId, this.send(chatId, artifactId));
      },
      Math.max(0, Math.min(still, since + SETTLE_MAX_MS - Date.now())),
    );
    timer.unref();
    this.settling.set(key, { timer, since });
  }

  private report(chatId: string, artifactId: string, sent: Promise<void>): Promise<void> {
    return sent.catch((e: Error) => this.deps.onError(e, chatId, artifactId));
  }

  /** Gives the agent everything it has not had from one page. */
  private send(chatId: string, artifactId: string): Promise<void> {
    const key = `${chatId}/${artifactId}`;
    const next = (this.sending.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const w = this.waiting(chatId, artifactId);
        if (w.messages.length === 0 && !w.contextNew) return;
        const given = { messages: w.messages, context: w.contextNew ? w.context : null };
        if (!(await this.deps.deliver(chatId, artifactId, given))) {
          throw new Error(`no host could take what was done on the page for chat ${chatId}`);
        }
        // More may have been done on the page while it was handed over.
        const now = this.waiting(chatId, artifactId);
        const had = new Set(w.messages.map((m) => m.id));
        writeDurably(this.file(chatId, artifactId, 'actions'), {
          ...now,
          messages: now.messages.filter((m) => !had.has(m.id)),
          contextNew: now.contextNew && JSON.stringify(now.context) !== JSON.stringify(w.context),
        });
      })
      .finally(() => {
        if (this.sending.get(key) === next) this.sending.delete(key);
      });
    this.sending.set(key, next);
    return next;
  }

  private pagesOf(chatId: string): string[] {
    const dir = join(this.deps.artifactsDir, chatId);
    if (!existsSync(dir)) return [];
    const end = '.actions.json';
    return readdirSync(dir)
      .filter((f) => f.endsWith(end))
      .map((f) => f.slice(0, -end.length));
  }

  /** The user has just written to the chat: its agent is told what changed on its pages too. */
  async sendWaiting(chatId: string): Promise<void> {
    for (const id of this.pagesOf(chatId)) await this.report(chatId, id, this.send(chatId, id));
  }

  /** Actions a stopped server had taken and not yet handed on. */
  resume(): void {
    if (!existsSync(this.deps.artifactsDir)) return;
    for (const chatId of readdirSync(this.deps.artifactsDir)) {
      if (!statSync(join(this.deps.artifactsDir, chatId)).isDirectory()) continue;
      for (const id of this.pagesOf(chatId)) {
        if (this.waiting(chatId, id).messages.length > 0) this.settle(chatId, id);
      }
    }
  }

  stop(): void {
    for (const { timer } of this.settling.values()) clearTimeout(timer);
    this.settling.clear();
  }
}

/** The [Page] message the agent reads. */
export function pageMessage(page: { title: string; path: string }, given: Handover): string {
  const out = [
    `[Page] "${page.title}" (${page.path}): what the user did on it, as the page reported it.`,
    ...given.messages.map((m) => `- ${m.at.slice(11, 19)} ${m.text}`),
  ];
  if (given.context) out.push(`The page's state now: ${JSON.stringify(given.context)}`);
  return out.join('\n');
}
