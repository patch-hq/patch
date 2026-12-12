// What the Codex adapter keeps about each of its threads, beside Codex's own
// store: where Codex saved the thread, so a resume finds it under whichever
// account wrote it. No conversation content: what a chat shows comes from
// Patch's record (spec/04 § History).
//
// Files live under `<patch home>/openai-history` as `<sessionId>.jsonl.path`,
// the name older hosts used, so existing threads still resume.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionProbe } from './history.js';

export class CodexSessions implements SessionProbe {
  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }

  private path(id: string): string {
    if (!id.startsWith('codex-') || !/^[a-zA-Z0-9-]+$/.test(id))
      throw new Error('Invalid codex session id');
    return join(this.root, `${id}.jsonl`);
  }

  /** Record a thread Codex has started, resumed or forked, and where it saved it. */
  begin(id: string, providerPath?: string): void {
    writeFileSync(this.path(id) + '.path', providerPath ?? '', { mode: 0o600 });
  }

  /** Where Codex saved the thread, if it said. */
  providerPath(id: string): string | undefined {
    const path = this.path(id) + '.path';
    if (!existsSync(path)) return undefined;
    const value = readFileSync(path, 'utf8');
    return value.length > 0 ? value : undefined;
  }

  hasSession(opts: { sessionId: string }): boolean {
    return existsSync(this.path(opts.sessionId) + '.path');
  }
}
