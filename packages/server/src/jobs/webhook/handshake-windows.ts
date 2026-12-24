// Until when each address's sender may hand over its secret, in
// `<account folder>/handshake-windows.json`. Not in the address file: the
// release before this one refuses an address holding a field it does not know,
// and can be put back by hand (deploy.md § Going back).

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Logger } from 'pino';

const File = z.record(z.number().int());

export class HandshakeWindows {
  private readonly path: string;
  private readonly until: Map<string, number>;

  constructor(dataDir: string, logger: Logger) {
    this.path = join(dataDir, 'handshake-windows.json');
    let held: Record<string, number> = {};
    if (existsSync(this.path)) {
      try {
        held = File.parse(JSON.parse(readFileSync(this.path, 'utf8')));
      } catch (err) {
        // Every window closed: a person opens one again.
        logger.error({ path: this.path, err: (err as Error).message }, 'handshake windows');
      }
    }
    this.until = new Map(Object.entries(held));
  }

  get(id: string): number | undefined {
    return this.until.get(id);
  }

  set(id: string, until: number | undefined): void {
    if (this.until.get(id) === until) return;
    if (until === undefined) this.until.delete(id);
    else this.until.set(id, until);
    const tmp = `${this.path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.until)), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
