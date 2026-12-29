import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthOkHost, ServerMoveRecord, WireEvent } from '@patch/wire';
import { LOCAL_ADMIN_HEADER, localAdminToken } from '../../src/local-admin.js';
import { openServerSecrets } from '../../src/server-secrets.js';
import { readMarker } from '../../src/server-move/marker.js';
import { MoveRefused, MoveService, type MoveHosts } from '../../src/server-move/service.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
let dir: string;
let data: string;
let ids = 0;
let clock = 1000;
const sent: Array<{ hostId: string; event: WireEvent }> = [];
const published: Array<ServerMoveRecord | null> = [];
const calls: string[] = [];

const host = (hostId: string, over: { online?: boolean; machineId?: string } = {}): AuthOkHost =>
  ({
    hostId,
    online: over.online ?? true,
    lastSeenAt: 1,
    host: {
      hostName: `Host ${hostId}`,
      ...(over.machineId ? { machineId: over.machineId } : {}),
    },
    accounts: [],
  }) as unknown as AuthOkHost;

let roster: AuthOkHost[];
const hosts: MoveHosts = {
  roster: () => roster,
  sendToHost: (hostId, event) => {
    sent.push({ hostId, event });
    return roster.find((h) => h.hostId === hostId)?.online === true;
  },
  onlineHostIds: () => roster.filter((h) => h.online).map((h) => h.hostId),
  publish: (r) => published.push(r),
};

function make(
  over: {
    relay?: boolean;
    managed?: boolean;
    release?: boolean;
    connected?: boolean;
    machineId?: string;
  } = {},
): MoveService {
  const svc = new MoveService({
    dataDir: data,
    ...(over.relay === false
      ? {}
      : {
          relay: {
            url: 'ws://relay',
            info: () => ({ url: 'ws://relay', channel: 'c', serverKey: 'k' }),
            connected: () => over.connected ?? true,
          },
        }),
    managed: over.managed ?? true,
    machineId: over.machineId,
    keys: () => ({ main: KEY }),
    releasePublished: () => over.release ?? true,
    lifecycle: {
      freeze: () => calls.push('freeze'),
      resume: () => calls.push('resume'),
      release: () => calls.push('release'),
    },
    newId: () => `move-${++ids}`,
    now: () => clock,
  });
  svc.attach(hosts);
  return svc;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-move-svc-'));
  data = join(dir, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'registry.json'), '{}');
  mkdirSync(join(data, 'accounts'));
  writeFileSync(join(data, 'accounts', 'chat.log'), 'hello');
  roster = [host('src'), host('target'), host('asleep', { online: false })];
  sent.length = 0;
  published.length = 0;
  calls.length = 0;
  ids = 0;
  clock = 1000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const refusal = async (p: Promise<unknown>): Promise<MoveRefused> =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: unknown) => {
      expect(e).toBeInstanceOf(MoveRefused);
      return e as MoveRefused;
    },
  );

describe('preflight', () => {
  it('sizes the folder and names who can take the server and why the others cannot', async () => {
    const p = await make().preflight();
    expect(p).toMatchObject({ eligible: true, dataFiles: 2, dataBytes: 7 });
    const by = Object.fromEntries(p.targets.map((t) => [t.hostId, t]));
    expect(by['target']).toMatchObject({ eligible: true, online: true });
    expect(by['asleep']?.reason).toMatch(/offline/);
  });

  it('marks the host on the same machine as current, from the machine id and nothing else', async () => {
    roster = [
      host('same', { machineId: 'M1' }),
      host('other', { machineId: 'M2' }),
      host('unreported'),
    ];
    const by = Object.fromEntries(
      (await make({ machineId: 'M1' }).preflight()).targets.map((t) => [t.hostId, t]),
    );
    expect(by['same']?.current).toBe(true);
    expect(by['other']?.current).toBeUndefined();
    expect(by['unreported']?.current).toBeUndefined();
  });

  it('marks nobody current when the server cannot read its machine id, even if names match', async () => {
    roster = [host('same', { machineId: 'M1' })];
    const p = await make().preflight();
    expect(p.targets.every((t) => t.current === undefined)).toBe(true);
  });

  it('says why a server reached by its own address cannot move', async () => {
    const p = await make({ relay: false }).preflight();
    expect(p.eligible).toBe(false);
    expect(p.reason).toMatch(/own address, not through a relay/);
  });

  it('says why a server whose relay is down cannot move', async () => {
    expect((await make({ connected: false }).preflight()).reason).toMatch(
      /not connected to its relay/,
    );
  });

  it('says why a server nothing restarts cannot move', async () => {
    expect((await make({ managed: false }).preflight()).reason).toMatch(/service manager/);
  });

  it('says why a server with no release to install cannot move', async () => {
    expect((await make({ release: false }).preflight()).reason).toMatch(/no server release/);
  });
});

describe('starting a move', () => {
  it('refuses for each reason, with the code a screen can show', async () => {
    expect((await refusal(make({ relay: false }).start({ targetHostId: 'target' }))).code).toBe(
      'not_relayed',
    );
    expect((await refusal(make({ managed: false }).start({ targetHostId: 'target' }))).code).toBe(
      'not_managed',
    );
    expect((await refusal(make().start({ targetHostId: 'nope' }))).code).toBe('unknown_host');
    expect((await refusal(make().start({ targetHostId: 'asleep' }))).code).toBe('host_offline');
    expect(sent).toEqual([]);
  });

  it('asks the target, publishes the record, and refuses a second move while one runs', async () => {
    const svc = make();
    const rec = await svc.start({ targetHostId: 'target' });
    expect(rec).toMatchObject({
      moveId: 'move-1',
      state: 'running',
      cancellable: true,
      targetName: 'Host target',
    });
    expect(rec.steps.map((s) => s.status)).toEqual([
      'active',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(sent).toEqual([
      {
        hostId: 'target',
        event: { type: 'server.move.start', hostId: 'target', moveId: 'move-1' },
      },
    ]);
    expect(published.at(-1)).toMatchObject({ moveId: 'move-1' });
    expect((await refusal(svc.start({ targetHostId: 'target' }))).code).toBe('already_moving');
  });

  it('asks for confirmation when the copy is large', async () => {
    const svc = make();
    // The threshold is 2 GiB; a sparse file states the size without writing it.
    const big = join(data, 'big.bin');
    writeFileSync(big, '');
    const { truncateSync } = await import('node:fs');
    truncateSync(big, 3 * 1024 ** 3);
    const r = await refusal(svc.start({ targetHostId: 'target' }));
    expect(r).toMatchObject({
      code: 'large_copy_unconfirmed',
      extra: { bytes: 3 * 1024 ** 3 + 7 },
    });
    expect((await svc.start({ targetHostId: 'target', confirmLargeCopy: true })).state).toBe(
      'running',
    );
  });
});

describe('freezing', () => {
  it('writes the marker before anything stops, tells hosts where to dial, and restarts', async () => {
    const svc = make();
    await svc.start({ targetHostId: 'target' });
    sent.length = 0;
    expect(svc.freeze('move-1', 'target')).toBeNull();
    expect(readMarker(data)).toMatchObject({
      role: 'source',
      state: 'frozen',
      moveId: 'move-1',
      hosts: ['src', 'target'],
    });
    const endpoints = sent.filter((s) => s.event.type === 'server.endpoint').map((s) => s.hostId);
    expect(endpoints).toEqual(['src', 'target']);
    expect(calls).toEqual(['freeze']);
  });

  it('refuses a freeze from a host that is not the target, or for another move', async () => {
    const svc = make();
    await svc.start({ targetHostId: 'target' });
    expect(() => svc.freeze('move-1', 'src')).toThrow(MoveRefused);
    expect(() => svc.freeze('move-9', 'target')).toThrow(MoveRefused);
    expect(readMarker(data)).toBeNull();
  });

  it('refuses the target itself once it has taken over an hour to get ready, and a new move may start', async () => {
    const svc = make();
    await svc.start({ targetHostId: 'target' });
    clock += 61 * 60 * 1000;
    expect(() => svc.freeze('move-1', 'target')).toThrow(/not under way/);
    expect(readMarker(data)).toBeNull();
    expect(svc.record()).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('within an hour'),
    });
    expect((await svc.start({ targetHostId: 'target' })).moveId).toBe('move-2');
  });
});

/** The server as a restart finds it: frozen, with the manifest ready. */
async function frozen(): Promise<{ svc: MoveService; root: string }> {
  const first = make();
  await first.start({ targetHostId: 'target' });
  first.freeze('move-1', 'target');
  const svc = make();
  await svc.begin();
  const answer = svc.freeze('move-1', 'target');
  expect(answer).toMatchObject({ moveId: 'move-1', files: 2, hosts: ['src', 'target'] });
  return { svc, root: answer!.rootHash };
}

describe('frozen', () => {
  it('serves the manifest and the bytes only to the target of this move', async () => {
    const { svc } = await frozen();
    expect(svc.manifestPage('move-1', 'target', 0, 1)).toMatchObject({
      next: 1,
      entries: [{ path: 'accounts/chat.log' }],
    });
    expect((await svc.chunk('move-1', 'target', 'accounts/chat.log', 1, 3)).toString()).toBe('ell');
    expect((await svc.chunk('move-1', 'target', 'accounts/chat.log', 3, 99)).toString()).toBe('lo');
    expect(() => svc.manifestPage('move-1', 'src', 0, 10)).toThrow(MoveRefused);
    await expect(svc.chunk('move-1', 'target', '../outside', 0, 1)).rejects.toThrow(MoveRefused);
    await expect(svc.chunk('move-1', 'target', 'registry.json/../../x', 0, 1)).rejects.toThrow(
      MoveRefused,
    );
  });

  it('shows the copy progress it is told', async () => {
    const { svc } = await frozen();
    svc.progress('target', { moveId: 'move-1', copy: { filesDone: 1, bytesDone: 5 } });
    expect(svc.record()?.copy).toEqual({ files: 2, filesDone: 1, bytes: 7, bytesDone: 5 });
    expect(svc.record()?.steps.map((s) => s.status)).toEqual([
      'done',
      'done',
      'active',
      'pending',
      'pending',
    ]);
  });

  it('records a folder that changed while frozen as failed, and still lets the person cancel', async () => {
    const { svc } = await frozen();
    writeFileSync(join(data, 'accounts', 'chat.log'), 'changed under us');
    const restarted = make();
    await restarted.begin();
    expect(restarted.record()).toMatchObject({ state: 'failed' });
    expect(() => restarted.freeze('move-1', 'target')).toThrow(MoveRefused);
    restarted.end('cancelled', 'Cancelled.');
    expect(readMarker(data)).toBeNull();
    void svc;
  });

  it('hands over only for the root it computed, and never twice differently', async () => {
    const { svc, root } = await frozen();
    svc.keys('move-1', 'target');
    expect(() => svc.commit('move-1', 'target', 'f'.repeat(64))).toThrow(MoveRefused);
    expect(readMarker(data)).toMatchObject({ state: 'frozen' });
    expect(svc.commit('move-1', 'target', root)).toEqual({ moveId: 'move-1', rootHash: root });
    expect(readMarker(data)).toMatchObject({ state: 'handed-over' });
    expect(svc.record()).toMatchObject({ cancellable: false });
    expect(svc.record()?.steps.map((s) => s.status)).toEqual([
      'done',
      'done',
      'done',
      'active',
      'pending',
    ]);
    // The target asking again after a lost answer gets the same one.
    expect(svc.commit('move-1', 'target', root)).toEqual({ moveId: 'move-1', rootHash: root });
    expect(() => svc.commit('move-1', 'target', 'f'.repeat(64))).toThrow(MoveRefused);
  });

  it('hands the keys to the target, and hands over only once it has taken them', async () => {
    const { svc, root } = await frozen();
    const refused = (() => {
      try {
        svc.commit('move-1', 'target', root);
      } catch (e) {
        return e as MoveRefused;
      }
    })();
    expect(refused).toMatchObject({ status: 409, code: 'keys_not_taken' });
    expect(readMarker(data)).toMatchObject({ state: 'frozen' });
    expect(svc.keys('move-1', 'target')).toEqual({ keys: { main: KEY } });
    expect(() => svc.commit('move-1', 'target', root)).not.toThrow();
  });

  it('knows after a restart that the target has the keys', async () => {
    const { svc, root } = await frozen();
    svc.keys('move-1', 'target');
    const restarted = make();
    await restarted.begin();
    expect(() => restarted.commit('move-1', 'target', root)).not.toThrow();
  });

  it('gives the keys only to the target of a frozen move', async () => {
    const { svc } = await frozen();
    expect(() => svc.keys('move-1', 'old')).toThrow(MoveRefused);
    expect(() => make().keys('move-1', 'target')).toThrow(MoveRefused);
  });

  it('lets go of the relay only after a hand-over', async () => {
    const { svc, root } = await frozen();
    expect(() => svc.release('move-1', 'target')).toThrow(MoveRefused);
    svc.keys('move-1', 'target');
    svc.commit('move-1', 'target', root);
    svc.release('move-1', 'target').stop();
    expect(calls.at(-1)).toBe('release');
  });
});

describe('ending a move before the hand-over', () => {
  it('cancels while only asking: no marker, the record says so', async () => {
    const svc = make();
    await svc.start({ targetHostId: 'target' });
    const ended = svc.end('cancelled', 'Cancelled.');
    expect(ended).toMatchObject({ state: 'cancelled', cancellable: false, reason: 'Cancelled.' });
    expect(readMarker(data)).toBeNull();
    expect(calls).toEqual([]);
    expect((await svc.start({ targetHostId: 'target' })).state).toBe('running');
  });

  it('unfreezes in place when cancelled while frozen: marker gone, restart asked, reason kept', async () => {
    const { svc } = await frozen();
    svc.end('cancelled', 'Cancelled.');
    expect(readMarker(data)).toBeNull();
    expect(calls).toEqual(['freeze', 'resume']);
    const afterRestart = new MoveService({
      dataDir: data,
      managed: true,
      keys: () => ({}),
      releasePublished: () => true,
      lifecycle: { freeze: () => undefined, resume: () => undefined, release: () => undefined },
      previous: svc.record(),
    });
    expect(afterRestart.record()).toMatchObject({ state: 'cancelled' });
  });

  it('turns a failure the target reports into the reason on the screen, and takes it from no other host', async () => {
    const { svc } = await frozen();
    expect(() => svc.abort('move-1', 'asleep', 'not mine to end')).toThrow(/not under way/);
    expect(svc.record()).toMatchObject({ state: 'running' });
    svc.abort('move-1', 'target', 'the disk is full');
    expect(svc.record()).toMatchObject({ state: 'failed', reason: 'the disk is full' });
    expect(svc.record()?.steps.find((s) => s.status === 'failed')?.step).toBe('copy');
  });

  it('says, when it ends after the keys were given, that the target has them', async () => {
    const { svc } = await frozen();
    svc.keys('move-1', 'target');
    svc.abort('move-1', 'target', 'Stopped.');
    expect(svc.record()?.reason).toMatch(/^Stopped\. Host target already had .* keys.*--recover/);
  });

  it('is too late once the data has been handed over', async () => {
    const { svc, root } = await frozen();
    svc.keys('move-1', 'target');
    svc.commit('move-1', 'target', root);
    expect(() => svc.end('cancelled', 'Cancelled.')).toThrow(/too late/);
    expect(readMarker(data)).toMatchObject({ state: 'handed-over' });
  });

  it('is ended by a recovery, or not at all when none runs', async () => {
    make().endForRecovery();
    const asking = make();
    await asking.start({ targetHostId: 'target' });
    asking.endForRecovery();
    expect(asking.record()).toMatchObject({ state: 'cancelled' });
    expect(() => asking.freeze('move-1', 'target')).toThrow(MoveRefused);
  });

  it('while frozen, pairs and recovers nothing, and says how to end the move', async () => {
    const { buildFrozen } = await import('../../src/server-move/frozen.js');
    const secrets = openServerSecrets(data);
    const token = localAdminToken(secrets);
    rmSync(join(data, 'registry.json'));
    const asking = make();
    await asking.start({ targetHostId: 'target' });
    asking.freeze('move-1', 'target');
    const app = await buildFrozen({ dataDir: data, moves: make(), secrets, logger: false });
    for (const url of ['/api/auth/local/pair', '/api/auth/local/recover']) {
      const ask = (headers: Record<string, string>) =>
        app.inject({ method: 'POST', url, headers, payload: {} });
      expect((await ask({})).statusCode).toBe(401);
      const refused = await ask({ [LOCAL_ADMIN_HEADER]: token });
      expect(refused.statusCode).toBe(503);
      expect(refused.json().message).toMatch(/stopped for a move/);
    }
    await app.close();
  });

  it('says there is nothing to cancel when no move runs', () => {
    expect(() => make().end('cancelled', 'x')).toThrow(MoveRefused);
  });
});
