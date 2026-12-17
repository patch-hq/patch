// The account is on the database before the app serves anything, and a restart does not move it again.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateUserKeypair } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('the app on the database', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-storage-boot-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function boot(first = false) {
    const registry = Registry.load(dir);
    if (first)
      registry.bootstrapAccount({ keypair: generateUserKeypair(() => new Uint8Array(32).fill(7)) });
    return buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
  }

  function leaveOldStore(): void {
    mkdirSync(join(dir, 'chat-logs'), { recursive: true });
    const message = (seq: number) => ({
      type: 'chat.message',
      chatId: 'old',
      role: seq % 2 ? 'assistant' : 'user',
      content: `message ${seq}`,
      seq,
      createdAt: 1000 + seq,
    });
    writeFileSync(
      join(dir, 'chat-logs', 'old.jsonl'),
      [0, 1, 2].map((seq) => JSON.stringify(message(seq))).join('\n') + '\n',
    );
  }

  it('starts a new account on an empty database', async () => {
    const built = await boot(true);
    try {
      expect(existsSync(join(dir, 'patch.db'))).toBe(true);
      expect((await built.store.roster.count({ section: ['all'] })).count).toBe(0);
    } finally {
      await built.app.close();
    }
  });

  it('moves an old account over before it serves, and only once', async () => {
    leaveOldStore();
    const first = await boot(true);
    try {
      const page = await first.store.records.page('old', { limit: 10 });
      expect(page.entries.map((e) => (e as { seq: number }).seq)).toEqual([0, 1, 2]);
    } finally {
      await first.app.close();
    }
    const again = await boot();
    try {
      const page = await again.store.records.page('old', { limit: 10 });
      expect(page.entries).toHaveLength(3);
    } finally {
      await again.app.close();
    }
  });
});
