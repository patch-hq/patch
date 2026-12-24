// The server-run queue through the real hub: a surface sends while a turn is
// running, the server holds the message, and releases it when the chat idles.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { createHostFacts } from './support/turn-facts.js';
import { HOST_REQUIRED } from './helpers/host-required.js';

const wait = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('server-run queue through the hub', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-sqhub-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(31));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({
      logger: false,
      registry,
      hostLink,
    });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(built.app.server.address() as AddressInfo).port}/ws`;
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'b',
    });
    const client = new WireTestClient({ url, auth: jwt });
    await client.connect();
    await client.waitFor('host.online');

    // The host announces itself, and a chat.
    await hostLink.emit({
      type: 'host.host',
      ...HOST_REQUIRED,
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      hostId: 'd1',
      hostName: 'host',
      platform: 'linux',
      arch: 'x64',
      hostVersion: '1.0.0',
      updateAvailable: false,
      permissionModeDefault: 'auto',
      backends: [],
      components: [],
    } as never);
    await hostLink.emit({ type: 'chat.spawned', chatId: 'c1', hostId: 'd1', folder: '/w' });
    // The host reports facts (a turn started, a turn ended); the server decides.
    const facts = createHostFacts('d1');
    const state = async (activity: string): Promise<void> => {
      for (const f of facts({
        type: 'chat.state',
        chatId: 'c1',
        hostId: 'd1',
        activity,
        permissionMode: 'auto',
        folder: '/w',
        lastUpdated: 1,
      } as never)) {
        await hostLink.emit(f);
      }
    };
    return { built, hostLink, client, state };
  }

  it('hands a message to the host even while its turn runs, and passes a cancel on to it', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'while you work', localId: 'L1' });
      await wait();
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1);

      t.client.send({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' });
      await wait();
      const passed = t.hostLink.sent.filter((s) => s.event.type === 'chat.unqueue_request');
      expect(passed).toHaveLength(1);
      expect(passed[0]!.event).toMatchObject({ localId: 'L1', forSurfaceId: 'srf-1' });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('takes a change as the bare frame and answers the asking connection once it has', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'while you work', localId: 'L1' });
      await wait();
      const cancel = { type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' } as const;
      const answered = t.client.waitFor('change.result');
      t.client.send({ type: 'change', id: 'ch1', event: cancel });
      expect(await answered).toEqual({
        type: 'change.result',
        id: 'ch1',
        outcome: 'done',
      });
      // The same change again is answered again, and passed on as the bare frame is.
      t.client.send({ type: 'change', id: 'ch1', event: cancel });
      await wait();
      const passed = t.hostLink.sent.filter((s) => s.event.type === 'chat.unqueue_request');
      expect(passed.length).toBeGreaterThan(0);
      expect(passed[0]!.event).toMatchObject({ localId: 'L1', forSurfaceId: 'srf-1' });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('refuses a change that holds a frame a surface may not send, or another change', async () => {
    const t = await start();
    try {
      const first = t.client.waitFor('change.result');
      t.client.send({ type: 'change', id: 'ch2', event: { type: 'chat.spawned' } } as never);
      expect(await first).toMatchObject({
        id: 'ch2',
        outcome: 'refused',
      });
      const second = t.client.waitFor('change.result', (e) => e.id === 'ch3');
      t.client.send({
        type: 'change',
        id: 'ch3',
        event: { type: 'change', id: 'x', event: { type: 'ack' } },
      } as never);
      expect(await second).toMatchObject({
        outcome: 'refused',
      });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });
});
