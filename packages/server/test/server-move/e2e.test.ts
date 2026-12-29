// A whole move of the server on loopback (spec/11 § Moving the server): two real
// servers, a real relay, and real host links, with a test service manager.

import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mintDaemonKey } from '@patch/auth';
import { buildManifest, rootOf } from '@patch/wire/server-move-files';
import { memoryKeyStore } from '../helpers/key-store.js';
import { fakeInstaller, gate, holdingFetch, makeWorld, until, type World } from './world.js';

let world: World;
afterEach(async () => {
  await world.close();
});

/** The seeded chats, which a running server leaves alone (it does write to its registry and logs). */
const chatsHash = async (dir: string): Promise<string> =>
  rootOf(
    (await buildManifest(dir, {})).entries.filter((e) => e.path.startsWith('accounts/main/chats')),
    {},
  );

describe('moving the server', () => {
  it('copies the folder to the target, starts it there and brings the hosts across', async () => {
    world = await makeWorld();
    await world.addHost({ id: 'target', mover: true, installer: fakeInstaller(world) });
    const follower = await world.addHost({ id: 'follower' });
    const before = await chatsHash(world.old.config.dataDir);

    const pre = await world.api('/api/server-move/preflight');
    expect(pre.status).toBe(200);
    expect(pre.body.eligible).toBe(true);
    expect(pre.body.targets.map((t: { hostId: string }) => t.hostId).sort()).toEqual([
      'follower',
      'target',
    ]);
    expect(pre.body.targets.every((t: { eligible: boolean }) => t.eligible)).toBe(true);

    const started = await world.api('/api/server-move', {
      method: 'POST',
      body: { targetHostId: 'target' },
    });
    expect(started.status).toBe(200);

    await until(() => world.fresh.current !== null, 30_000, 'new server up');
    await until(
      async () => (await world.apiOn(world.fresh, '/api/server-move')).body.move?.state === 'done',
      30_000,
      'move done',
    );
    // The key is not in the folder that was copied; it was carried and stored, and the new server reads its secrets.
    expect(existsSync(join(world.fresh.config.dataDir, 'accounts', 'main', 'secrets.key'))).toBe(
      false,
    );
    const settings = await world.apiOn(world.fresh, '/api/settings/shared');
    expect(settings.body.problem).toBeUndefined();
    const done = (await world.apiOn(world.fresh, '/api/server-move')).body.move;
    expect(done.steps.every((s: { status: string }) => s.status === 'done')).toBe(true);
    expect(done.hosts).toEqual({ expected: 2, reconnected: 2 });

    expect(await chatsHash(world.fresh.config.dataDir)).toBe(before);
    expect(world.old.exits.at(-1)).toBe(0);
    expect(world.old.current).toBeNull();
    const marker = JSON.parse(
      readFileSync(join(world.old.config.dataDir, 'server-move.json'), 'utf8'),
    );
    expect(marker.state).toBe('handed-over');
    expect(follower.endpoint.http()).not.toBe(world.old.base);
    expect(existsSync(join(world.root, 'new', 'move-receipt.json'))).toBe(false);
  }, 120_000);

  const start = (hostId = 'target') =>
    world.api('/api/server-move', { method: 'POST', body: { targetHostId: hostId } });
  const record = async (slot = world.old) =>
    (await world.apiOn(slot, '/api/server-move')).body.move;
  const upAndUnfrozen = async (): Promise<void> => {
    await until(
      async () =>
        (await world.apiOn(world.old, '/api/server-move/preflight').catch(() => ({ status: 0 })))
          .status === 200,
      30_000,
      'old server running normally',
    );
  };

  describe('refused', () => {
    it('refuses a server reached by its own address', async () => {
      world = await makeWorld({ noRelay: true });
      await world.addHost({ id: 'target', mover: true, installer: fakeInstaller(world) });
      const pre = await world.api('/api/server-move/preflight');
      expect(pre.body.eligible).toBe(false);
      const res = await start();
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body.error).toBe('not_relayed');
    }, 60_000);

    it('refuses the target’s credential without the target’s signature, and does not stop', async () => {
      world = await makeWorld();
      const hold = gate();
      const installer = fakeInstaller(world, { onPrepare: hold.wait });
      await world.addHost({ id: 'target', mover: true, installer });
      const { moveId } = (await start()).body.move;
      const copied = await mintDaemonKey({
        userPrivateKey: world.user.privateKey,
        hostId: 'target',
        label: 'target',
      });
      for (const path of ['freeze', 'commit', 'release', 'abort', `keys?moveId=${moveId}`]) {
        const res = await fetch(`${world.old.base}/api/server-move/${path}`, {
          method: path.startsWith('keys') ? 'GET' : 'POST',
          headers: { authorization: `Bearer ${copied}` },
        });
        expect(res.status, path).toBe(403);
      }
      expect(await record()).toMatchObject({ state: 'running' });
      expect(world.old.exits).toEqual([]);
      hold.open();
    }, 60_000);

    it('refuses a host that is not there', async () => {
      world = await makeWorld();
      expect((await start('nobody')).body.error).toBe('unknown_host');
    }, 60_000);
  });

  describe('ending a move without moving', () => {
    it('lets the person cancel while the target is still installing', async () => {
      world = await makeWorld();
      const hold = gate();
      await world.addHost({
        id: 'target',
        mover: true,
        installer: fakeInstaller(world, { onPrepare: hold.wait }),
      });
      expect((await start()).status).toBe(200);
      await until(() => hold.reached(), 10_000, 'installing');
      expect(
        (await world.api('/api/server-move/cancel', { method: 'POST', body: {} })).status,
      ).toBe(200);
      hold.open();
      await until(
        async () => (await record().catch(() => null))?.state === 'cancelled',
        20_000,
        'cancelled',
      );
      await upAndUnfrozen();
      expect(world.fresh.current).toBeNull();
      expect(existsSync(join(world.old.config.dataDir, 'server-move.json'))).toBe(false);
    }, 90_000);

    it('lets the person cancel mid-copy: the old server unfreezes and the target discards the copy', async () => {
      world = await makeWorld();
      const hold = gate();
      const before = await chatsHash(world.old.config.dataDir);
      await world.addHost({
        id: 'target',
        mover: true,
        installer: fakeInstaller(world),
        fetchImpl: holdingFetch('/api/server-move/file', hold),
      });
      expect((await start()).status).toBe(200);
      await until(() => hold.reached(), 30_000, 'copying');
      expect(
        (await world.api('/api/server-move/cancel', { method: 'POST', body: {} })).status,
      ).toBe(200);
      hold.open();
      await until(
        async () => (await record().catch(() => null))?.state === 'cancelled',
        30_000,
        'cancelled',
      );
      await upAndUnfrozen();
      expect(world.fresh.current).toBeNull();
      expect(existsSync(join(world.old.config.dataDir, 'server-move.json'))).toBe(false);
      expect(await chatsHash(world.old.config.dataDir)).toBe(before);
      // The target drops the copy after the in-flight chunks land, not at the moment of cancelling.
      await until(
        () => !existsSync(join(world.root, 'new', 'data.partial')),
        30_000,
        'copy discarded',
      );
    }, 120_000);

    it('fails, and unfreezes the old server, when the target cannot install', async () => {
      world = await makeWorld();
      await world.addHost({
        id: 'target',
        mover: true,
        installer: {
          prepare: async () => Promise.reject(new Error('disk full')),
          importKeys: async () => undefined,
          start: async () => undefined,
        },
      });
      expect((await start()).status).toBe(200);
      await until(
        async () => (await record().catch(() => null))?.state === 'failed',
        20_000,
        'failed',
      );
      expect((await record()).reason).toContain('disk full');
      await upAndUnfrozen();
      expect(world.fresh.current).toBeNull();
    }, 90_000);

    it('fails, and unfreezes the old server, when the carried key does not decrypt the secrets on the target', async () => {
      world = await makeWorld();
      await world.addHost({ id: 'target', mover: true, installer: fakeInstaller(world) });
      for (const folder of readdirSync(join(world.old.config.dataDir, 'accounts'))) {
        memoryKeyStore(join(world.old.config.dataDir, 'accounts', folder)).set(randomBytes(32));
      }
      expect((await start()).status).toBe(200);
      await until(
        async () => (await record().catch(() => null))?.state === 'failed',
        30_000,
        'failed',
      );
      expect((await record()).reason).toContain('does not decrypt');
      await upAndUnfrozen();
      expect(world.fresh.current).toBeNull();
      await until(
        () => !existsSync(join(world.root, 'new', 'data.partial')),
        30_000,
        'copy discarded',
      );
    }, 90_000);

    it('refuses to cancel once the old server has handed over', async () => {
      world = await makeWorld();
      const hold = gate();
      await world.addHost({
        id: 'target',
        mover: true,
        installer: fakeInstaller(world),
        fetchImpl: holdingFetch('/api/server-move/release', hold),
      });
      expect((await start()).status).toBe(200);
      await until(() => hold.reached(), 30_000, 'committed, not yet released');
      const res = await world.api('/api/server-move/cancel', { method: 'POST', body: {} });
      expect(res.status).toBe(409);
      hold.open();
      await until(
        async () => (await record(world.fresh).catch(() => null))?.state === 'done',
        30_000,
        'done',
      );
    }, 120_000);
  });

  describe('a process dying mid-move', () => {
    it('the old server killed while frozen comes back frozen and the copy carries on', async () => {
      world = await makeWorld();
      const hold = gate();
      // A restarted server writes its own registry and logs, so only the seeded chats are compared.
      const before = await chatsHash(world.old.config.dataDir);
      await world.addHost({
        id: 'target',
        mover: true,
        installer: fakeInstaller(world),
        fetchImpl: holdingFetch('/api/server-move/file', hold),
      });
      await world.addHost({ id: 'follower' });
      expect((await start()).status).toBe(200);
      await until(() => hold.reached(), 30_000, 'copying');
      await world.old.kill();
      await world.old.restart();
      hold.open();
      await until(
        async () => (await record(world.fresh).catch(() => null))?.state === 'done',
        60_000,
        'done',
      );
      expect(await chatsHash(world.fresh.config.dataDir)).toBe(before);
    }, 150_000);

    it('the target dying after the hand-over and before the start finishes the start when it comes back', async () => {
      world = await makeWorld();
      let crashed = false;
      const installer = fakeInstaller(world, {
        onStart: async () => {
          if (!crashed) {
            crashed = true;
            throw new Error('target process died');
          }
        },
      });
      const target = await world.addHost({ id: 'target', mover: true, installer });
      await world.addHost({ id: 'follower' });
      expect((await start()).status).toBe(200);
      await until(() => crashed, 30_000, 'first start attempt');
      await until(
        () => existsSync(join(world.root, 'hosts', 'target', 'server-move-host.json')),
        5_000,
        'state kept',
      );
      await target.mover!.resume();
      await until(
        async () => (await record(world.fresh).catch(() => null))?.state === 'done',
        60_000,
        'done',
      );
      expect(world.fresh.current).not.toBeNull();
    }, 150_000);

    it('a data folder copied but never confirmed whole refuses to start', async () => {
      world = await makeWorld();
      const hold = gate();
      await world.addHost({
        id: 'target',
        mover: true,
        installer: fakeInstaller(world, { onStart: hold.wait }),
      });
      expect((await start()).status).toBe(200);
      await until(() => hold.reached(), 30_000, 'committed');
      rmSync(join(world.root, 'new', 'move-receipt.json'), { force: true });
      hold.open();
      await until(() => world.fresh.exits.includes(78), 30_000, 'refused');
      expect(world.fresh.current).toBeNull();
    }, 120_000);
  });
});
