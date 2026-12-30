// A page's data and what comes back from it (spec/14 § Artifacts — Live data). The agent keeps the data
// in a JSON file of its own beside the page, so changing what a page shows never publishes the page
// again: the host sends the file here, and every open copy is told at once.
//
// Nothing the page's script made goes to the agent by itself. What does comes from the app showing
// the page, as the text the user was shown and pressed Send on; the chat's own message queue holds
// it until a host is there.
//
// NO FALLBACK: a malformed file throws.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_QUOTE_CHARS } from '@patch/wire';
import { z } from 'zod';

export const MAX_DATA_BYTES = 1024 * 1024;
/** One action, as a surface sends it. */
export const MAX_ACTION_BYTES = 128 * 1024;

/** What the user sent from a page with one press of Send: a line for each thing they did. */
export const PageAction = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(MAX_QUOTE_CHARS),
});
export type PageAction = z.infer<typeof PageAction>;

export interface ArtifactData {
  /** Moves on every change; 0 for a page that has never been given data. */
  rev: number;
  data: unknown;
}

export type LiveEvent = 'data' | 'saved';

export interface ArtifactLiveDeps {
  artifactsDir: string;
  /** Hands the chat's host what the user sent; false when no host could take it. */
  deliver: (
    chatId: string,
    artifactId: string,
    action: PageAction,
    byAgent: boolean,
  ) => Promise<boolean>;
  /** Tells the chat its page's data file cannot be read. */
  tellBroken: (chatId: string, artifactId: string, why: string) => Promise<boolean>;
}

function writeDurably(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(value), 'utf8');
  renameSync(`${file}.tmp`, file);
}

export class ArtifactLive {
  private readonly listeners = new Map<string, Set<(e: LiveEvent) => void>>();

  constructor(private readonly deps: ArtifactLiveDeps) {}

  private file(chatId: string, artifactId: string): string {
    return join(this.deps.artifactsDir, chatId, `${artifactId}.data.json`);
  }

  // --- data ------------------------------------------------------------------

  data(chatId: string, artifactId: string): ArtifactData {
    const f = this.file(chatId, artifactId);
    if (!existsSync(f)) return { rev: 0, data: null };
    return JSON.parse(readFileSync(f, 'utf8')) as ArtifactData;
  }

  /** The new rev; the same data again changes nothing. */
  setData(chatId: string, artifactId: string, data: unknown): number {
    const was = this.data(chatId, artifactId);
    if (was.rev > 0 && JSON.stringify(was.data) === JSON.stringify(data)) return was.rev;
    const rev = was.rev + 1;
    writeDurably(this.file(chatId, artifactId), { rev, data });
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

  /** Gives the agent what the user sent. */
  async send(
    chatId: string,
    artifactId: string,
    action: PageAction,
    byAgent: boolean,
  ): Promise<void> {
    if (!(await this.deps.deliver(chatId, artifactId, action, byAgent))) {
      throw new Error(`no host could take the message for chat ${chatId}`);
    }
  }
}

/** The [Page] message the agent reads. */
export function pageMessage(
  page: { title: string; path: string },
  action: PageAction,
  byAgent = false,
): string {
  return [
    `[Page] "${page.title}" (${page.path})`,
    `${byAgent ? 'Another agent' : 'The user'} pressed Send on this, in the words of the page:`,
    ...action.text.split('\n').map((line) => `- ${line}`),
  ].join('\n');
}
