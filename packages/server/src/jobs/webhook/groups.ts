// Webhook groups: named sets of addresses, like labels (spec/08 § Webhook
// groups). One small file, `<dataDir>/webhook-groups.json`, written atomically.
// Membership is not here: an address carries the ids of the groups it is in.

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Logger } from 'pino';
import { WebhookGroup } from '@patch/wire/jobs';

const File = z.object({ groups: z.array(WebhookGroup) }).strict();

export class GroupStore {
  private readonly path: string;
  private readonly cache = new Map<string, WebhookGroup>();

  constructor(
    dataDir: string,
    private readonly logger: Logger,
    private readonly nowMs: () => number,
  ) {
    this.path = join(dataDir, 'webhook-groups.json');
    if (!existsSync(this.path)) return;
    // The file is the only record of the groups: a file that cannot be read stops the boot, never reads as empty.
    const parsed = File.safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
    if (!parsed.success) {
      throw new Error(`${this.path} is not a groups file: ${parsed.error.message}`);
    }
    for (const g of parsed.data.groups) this.cache.set(g.id, g);
  }

  list(): WebhookGroup[] {
    return [...this.cache.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): WebhookGroup | null {
    return this.cache.get(id) ?? null;
  }

  /** Names are unique, ignoring case: the agent tools name groups by name. */
  byName(name: string): WebhookGroup | null {
    const n = name.trim().toLowerCase();
    return this.list().find((g) => g.name.toLowerCase() === n) ?? null;
  }

  create(id: string, name: string): WebhookGroup {
    const clean = name.trim();
    if (clean === '') throw new Error('a group needs a name');
    if (this.byName(clean)) throw new Error(`a group named "${clean}" already exists`);
    const group: WebhookGroup = { id, name: clean, createdAt: this.nowMs() };
    this.cache.set(id, group);
    this.write();
    return group;
  }

  rename(id: string, name: string): WebhookGroup {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`group not found: ${id}`);
    const clean = name.trim();
    if (clean === '') throw new Error('a group needs a name');
    const clash = this.byName(clean);
    if (clash && clash.id !== id) throw new Error(`a group named "${clean}" already exists`);
    const next = { ...existing, name: clean };
    this.cache.set(id, next);
    this.write();
    return next;
  }

  delete(id: string): boolean {
    if (!this.cache.delete(id)) return false;
    this.write();
    return true;
  }

  private write(): void {
    const tmp = `${this.path}.tmp-${process.pid}-${this.nowMs()}`;
    writeFileSync(tmp, JSON.stringify({ groups: this.list() }, null, 2), 'utf8');
    const fd = openSync(tmp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
    this.logger.debug({ count: this.cache.size }, 'webhook-groups: written');
  }
}
