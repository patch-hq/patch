// A page's data and what comes back from it (spec/14 § Artifacts — Live data). The agent keeps the data
// in a JSON file of its own beside the page, so changing what a page shows never publishes the page
// again: the host sends the file here, and every open copy is told at once.
//
// The page keeps its own state here (`ui/update-model-context`): only the latest, and it wakes nobody.
// An action wakes the agent, so it comes from the app showing the page, once the user has pressed
// Send; the chat's own message queue holds it until a host is there.
//
// NO FALLBACK: a malformed file throws, and state is owed until a host took it.

import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_QUOTE_CHARS } from '@patch/wire';
import { z } from 'zod';

export const MAX_DATA_BYTES = 1024 * 1024;
/** One request from a page. */
export const MAX_REQUEST_BYTES = 128 * 1024;
const CONTEXT_MAX_CHARS = 64_000;

/** What the user sent from a page with one press of Send: a line for each thing they did. */
export const PageAction = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(MAX_QUOTE_CHARS),
});
export type PageAction = z.infer<typeof PageAction>;

/** What a page may ask by its link, in MCP Apps' own shape: to keep its state. */
export const PageRequest = z.object({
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
});

export interface ArtifactData {
  /** Moves on every change; 0 for a page that has never been given data. */
  rev: number;
  data: unknown;
}

const PageState = z.object({
  context: z.record(z.unknown()).nullable(),
  /** The agent has not been given `context` yet. */
  contextNew: z.boolean(),
});
type PageState = z.infer<typeof PageState>;

/** What one hand-over gives the agent. */
export interface Handover {
  action?: PageAction | undefined;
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
}

function writeDurably(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(value), 'utf8');
  renameSync(`${file}.tmp`, file);
}

export class ArtifactLive {
  private readonly listeners = new Map<string, Set<(e: LiveEvent) => void>>();
  /** One delivery at a time for a page, so what comes from it keeps its order. */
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

  // --- what the agent is told ----------------------------------------------------

  private state(chatId: string, artifactId: string): PageState {
    const f = this.file(chatId, artifactId, 'actions');
    if (!existsSync(f)) return { context: null, contextNew: false };
    return PageState.parse(JSON.parse(readFileSync(f, 'utf8')));
  }

  /** The page's state: only the latest is kept, and it wakes nobody. */
  keepContext(chatId: string, artifactId: string, context: Record<string, unknown>): void {
    if (JSON.stringify(context) === JSON.stringify(this.state(chatId, artifactId).context)) return;
    writeDurably(this.file(chatId, artifactId, 'actions'), { context, contextNew: true });
  }

  /** Gives the agent what the user sent, if anything, and the page's state if it has not had it. */
  send(chatId: string, artifactId: string, action?: PageAction): Promise<void> {
    const key = `${chatId}/${artifactId}`;
    const next = (this.sending.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const { context, contextNew } = this.state(chatId, artifactId);
        if (!action && !contextNew) return;
        const given = { action, context: contextNew ? context : null };
        if (!(await this.deps.deliver(chatId, artifactId, given))) {
          throw new Error(`no host could take the message for chat ${chatId}`);
        }
        // The page may have moved on while its state was handed over.
        const now = JSON.stringify(this.state(chatId, artifactId).context);
        if (contextNew && now === JSON.stringify(context)) {
          writeDurably(this.file(chatId, artifactId, 'actions'), { context, contextNew: false });
        }
      })
      .finally(() => {
        if (this.sending.get(key) === next) this.sending.delete(key);
      });
    this.sending.set(key, next);
    return next;
  }

  /** The user has just written to the chat: its agent is told what changed on its pages too. */
  async sendWaiting(chatId: string): Promise<void> {
    const dir = join(this.deps.artifactsDir, chatId);
    if (!existsSync(dir)) return;
    const end = '.actions.json';
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(end)) continue;
      const id = f.slice(0, -end.length);
      await this.send(chatId, id).catch((e: Error) => this.deps.onError(e, chatId, id));
    }
  }
}

/** The [Page] message the agent reads. */
export function pageMessage(page: { title: string; path: string }, given: Handover): string {
  const out = [`[Page] "${page.title}" (${page.path})`];
  if (given.action) {
    out.push('The user pressed Send on this, in the words of the page:');
    out.push(...given.action.text.split('\n').map((line) => `- ${line}`));
  }
  if (given.context) {
    out.push("The page's state now, as its own script set it. The user was not shown this:");
    out.push(JSON.stringify(given.context));
  }
  return out.join('\n');
}
