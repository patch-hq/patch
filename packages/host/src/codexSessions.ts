// What the Codex adapter keeps about each of its threads, beside Codex's own
// store: where Codex saved the thread, so a resume finds it under whichever
// account wrote it. No conversation content: what a chat shows comes from
// Patch's record (spec/04 § History).
//
// Files live under `<patch home>/openai-history` as `<sessionId>.jsonl.path`,
// the name older hosts used, so existing threads still resume.

import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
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

  /**
   * Where Codex, run under `home`, opens the thread. It opens only what its own home holds, and each account
   * has one, so a thread another account wrote is linked in: one file, whichever of them adds to it.
   */
  pathIn(home: string, id: string): string | undefined {
    const saved = this.providerPath(id);
    const place = saved?.split('/sessions/').at(-1);
    if (saved === undefined || place === undefined || place === saved || !existsSync(saved))
      return saved;
    const own = join(home, 'sessions', place);
    if (existsSync(own) && statSync(own).ino === statSync(saved).ino) return own;
    mkdirSync(dirname(own), { recursive: true, mode: 0o700 });
    const link = `${own}.${randomUUID()}`;
    linkSync(saved, link);
    renameSync(link, own);
    return own;
  }

  hasSession(opts: { sessionId: string }): boolean {
    return existsSync(this.path(opts.sessionId) + '.path');
  }
}
