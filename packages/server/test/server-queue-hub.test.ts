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
import { createHostFacts, hostSnapshot } from './support/turn-facts.js';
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

  describe('a change that means this one, now', () => {
    const resultOf = (t: Awaited<ReturnType<typeof start>>, id: string) =>
      t.client.waitFor('change.result', (e) => e.id === id);
    const stops = (t: Awaited<ReturnType<typeof start>>) =>
      t.hostLink.sent.filter((s) => s.event.type === 'chat.stop_request');

    it('stops the turn it names, and says nothing of the turn to the host', async () => {
      const t = await start();
      try {
        await t.state('running');
        await t.client.waitFor(
          'chat.state',
          (e) => e.chatId === 'c1' && e.chatStatus?.turnId !== undefined,
        );
        const turnId = 'ht-c1';
        const answered = resultOf(t, 'ch1');
        t.client.send({
          type: 'change',
          id: 'ch1',
          event: { type: 'chat.stop_request', chatId: 'c1', turnId },
        });
        expect(await answered).toMatchObject({ outcome: 'done' });
        expect(stops(t)).toHaveLength(1);
        expect(stops(t)[0]!.event).toEqual({ type: 'chat.stop_request', chatId: 'c1' });
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('answers stale, and stops nothing, for a turn that is no longer the running one', async () => {
      const t = await start();
      try {
        await t.state('running');
        const answered = resultOf(t, 'ch2');
        t.client.send({
          type: 'change',
          id: 'ch2',
          event: { type: 'chat.stop_request', chatId: 'c1', turnId: 'an-earlier-turn' },
        });
        expect(await answered).toMatchObject({ outcome: 'stale' });
        expect(stops(t)).toHaveLength(0);
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('answers stale for a stop of a chat that is not running at all', async () => {
      const t = await start();
      try {
        const answered = resultOf(t, 'ch3');
        t.client.send({
          type: 'change',
          id: 'ch3',
          event: { type: 'chat.stop_request', chatId: 'c1', turnId: 'ht-c1' },
        });
        expect(await answered).toMatchObject({ outcome: 'stale' });
        expect(stops(t)).toHaveLength(0);
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('a bare stop from an older client still stops whatever is running', async () => {
      const t = await start();
      try {
        await t.state('running');
        t.client.send({ type: 'chat.stop_request', chatId: 'c1' });
        await wait();
        expect(stops(t)).toHaveLength(1);
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('answers later, and relays nothing, while the host cannot be reached', async () => {
      const t = await start();
      try {
        await t.state('running');
        t.hostLink.reachable = false;
        const answered = resultOf(t, 'ch4');
        t.client.send({
          type: 'change',
          id: 'ch4',
          event: { type: 'chat.model_request', chatId: 'c1', model: 'm' },
        });
        expect(await answered).toMatchObject({ outcome: 'later' });
        t.hostLink.reachable = true;
        const again = resultOf(t, 'ch4');
        t.client.send({
          type: 'change',
          id: 'ch4',
          event: { type: 'chat.model_request', chatId: 'c1', model: 'm' },
        });
        expect(await again).toMatchObject({ outcome: 'done' });
        expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.model_request')).toHaveLength(
          1,
        );
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('sends a Continue that names the failure it saw, without the turn', async () => {
      const t = await start();
      try {
        await t.hostLink.emit(
          hostSnapshot(
            'c1',
            {
              failed: { code: 'sdk_error', message: 'x' },
              lastEnd: { turnId: 'tf', cause: 'failed' },
            },
            'd1',
          ),
        );
        await t.client.waitFor('chat.state', (e) => e.chatStatus?.lastEnd?.turnId === 'tf');
        const answered = resultOf(t, 'ch6');
        t.client.send({
          type: 'change',
          id: 'ch6',
          event: { type: 'chat.continue_request', chatId: 'c1', turnId: 'tf' },
        });
        expect(await answered).toMatchObject({ outcome: 'done' });
        const sent = t.hostLink.sent.filter((s) => s.event.type === 'chat.continue_request');
        expect(sent.map((s) => s.event)).toEqual([{ type: 'chat.continue_request', chatId: 'c1' }]);
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('answers stale for a Continue of a failure that is not the latest, and sends the latest', async () => {
      const t = await start();
      try {
        await t.state('errored');
        await t.client.waitFor(
          'chat.state',
          (e) => e.chatId === 'c1' && e.chatStatus?.state === 'failed',
        );
        const stale = resultOf(t, 'ch5');
        t.client.send({
          type: 'change',
          id: 'ch5',
          event: { type: 'chat.continue_request', chatId: 'c1', turnId: 'older' },
        });
        expect(await stale).toMatchObject({ outcome: 'stale' });
        expect(
          t.hostLink.sent.filter((s) => s.event.type === 'chat.continue_request'),
        ).toHaveLength(0);
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });
  });

  describe('a change sent twice under one id', () => {
    it('is done once when the copy arrives while the first is still being handled', async () => {
      const t = await start();
      try {
        const results: unknown[] = [];
        const both = new Promise<void>((done) =>
          t.client.on('change.result', (e: unknown) => {
            results.push(e);
            if (results.length === 2) done();
          }),
        );
        for (let n = 0; n < 2; n += 1)
          t.client.send({
            type: 'change',
            id: 'racing',
            event: { type: 'chat.model_request', chatId: 'c1', model: 'm' },
          });
        await both;
        expect(results).toEqual([
          expect.objectContaining({ id: 'racing', outcome: 'done' }),
          expect.objectContaining({ id: 'racing', outcome: 'done' }),
        ]);
        expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.model_request')).toHaveLength(
          1,
        );
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });

    it('is done once, and the second is answered done without reaching the host again', async () => {
      const t = await start();
      try {
        for (const n of [1, 2]) {
          const answered = t.client.waitFor('change.result', (e) => e.id === 'twice');
          t.client.send({
            type: 'change',
            id: 'twice',
            event: { type: 'chat.model_request', chatId: 'c1', model: 'm' },
          });
          expect(await answered, `send ${n}`).toMatchObject({ outcome: 'done' });
        }
        expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.model_request')).toHaveLength(
          1,
        );
      } finally {
        await t.client.close();
        await t.built.app.close();
      }
    });
  });
});
