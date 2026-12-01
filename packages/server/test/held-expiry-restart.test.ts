// A message held for an away host that waited past the limit while the server was
// down reads as failed, with why, the moment the server is back (spec/12 §
// Host-offline UX): the chat is not left queued, and nothing is shown only by a
// surface that happens to be connected.

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';

const HOST = 'h1';
const CHAT = 'c-expiry';

describe('a held message that aged out while the server was down', () => {
  let dir: string;
  let built: BuiltApp | null = null;
  afterEach(async () => {
    await built?.app.close();
    built = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it('is failed with the reason once the server is back, and the chat is told', async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-expiry-'));
    const kp = generateUserKeypair();
    const boot = async () => {
      const registry = Registry.load(dir);
      if (!registry.getAccount()) registry.bootstrapAccount({ keypair: kp });
      registry.setDaemonKey({ hostId: HOST, publicKey: kp.publicKey, issuedAt: Date.now() });
      return buildAll({
        registry,
        logger: false,
        pushBackend: { send: async () => ({ ok: true }) } as never,
      });
    };
    built = await boot();
    built.hostLink.injectHostEvent({
      type: 'chat.spawned',
      hostId: HOST,
      chatId: CHAT,
      folder: '/w',
    } as WireEvent);
    built.hostLink.sendTo(HOST, 'srf', {
      type: 'chat.input',
      chatId: CHAT,
      message: 'never picked up',
      localId: 'L1',
    });
    await built.app.close();

    const inboxDir = join(dir, 'host-inbox');
    const old = Date.now() - 8 * 24 * 3600_000;
    for (const f of readdirSync(inboxDir)) {
      const p = join(inboxDir, f);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/"at":\d+/g, `"at":${old}`));
    }

    built = await boot();
    const row = built.chatRegistry.get(CHAT);
    expect(row?.chatStatus?.state).toBe('failed');
    expect(row?.chatStatus).toMatchObject({ reason: 'held_message_expired' });
  });
});
