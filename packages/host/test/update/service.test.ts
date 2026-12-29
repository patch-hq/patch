// The update service end to end against a real record on disk and a faked installer: what it
// writes at each step, what it reports, and when it declines to act.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyRelease } from '@patch/auth';
import {
  UPDATE_STUCK_AFTER_MS,
  describeUpdateStatus,
  restartingReason,
  restartingVersion,
} from '@patch/wire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXIT } from '../../src/installer/exitCodes.js';
import { reachesHostKeys } from '../../src/keyGuard.js';
import type { InstallerExit } from '../../src/update/apply.js';
import { fetchBuild } from '../../src/update/fetch.js';
import { afterFailure } from '../../src/update/policy.js';
import {
  readRecord,
  updateRecord,
  updateRecordPath,
  type UpdateRecord,
} from '../../src/update/record.js';
import { UpdateService, type UpdateServiceDeps } from '../../src/update/service.js';
import {
  TEST_KEY,
  quietLogger,
  release,
  releaseFiles,
  serving,
  signedRelease,
  type Tamper,
} from './helpers.js';

let dir: string;
let home: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'update-service-'));
  home = join(dir, 'home');
  mkdirSync(join(home, 'versions', '1.0.0'), { recursive: true });
  symlinkSync(join(home, 'versions', '1.0.0'), join(home, 'current'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const exited = (code: number, output = ''): InstallerExit => ({
  code,
  signal: null,
  timedOut: false,
  output,
});
const rec = () => readRecord(home, () => undefined);

/** What staging `version` leaves: the signed release as the server served it. */
function stage(
  version: string,
  opts: { tamper?: Tamper } = {},
  staged = join(home, 'staged', version),
) {
  mkdirSync(staged, { recursive: true });
  for (const [name, bytes] of Object.entries(releaseFiles(dir, version, opts))) {
    writeFileSync(join(staged, name), bytes);
  }
}

function service(
  over: Partial<UpdateServiceDeps> & {
    installer?: InstallerExit;
    build?: string | null;
    server?: string | null;
  } = {},
) {
  const ran = vi.fn();
  const { installer = exited(0), build = '1.0.1', server = '9.9.9', ...rest } = over;
  const svc = new UpdateService({
    serverUrl: 'http://s',
    patchHome: home,
    version: '1.0.0',
    target: 'linux-x64',
    autoUpdateHosts: () => true,
    activeCalls: () => 0,
    tell: () => undefined,
    announce: () => undefined,
    logger: quietLogger,
    lifecycle: { own: () => undefined } as never,
    fetchImpl: build
      ? release(dir, build)
      : serving(signedRelease({ version: '1.0.0', files: {}, hosts: [] })),
    releasePublicKey: TEST_KEY.publicKey,
    runInstaller: async (o) => {
      ran(o);
      return installer;
    },
    ...rest,
  });
  if (server) svc.serverRunning(server);
  return { svc, ran };
}

describe('an unattended update', () => {
  it('downloads, hands over to the installer and leaves the attempt on the record for the new host to settle', async () => {
    const { svc, ran } = service();
    const res = await svc.update();
    expect(res).toMatchObject({ applied: true });
    expect(ran).toHaveBeenCalledOnce();
    expect(ran.mock.calls[0]![0].args).toEqual(['--non-interactive']);
    expect(ran.mock.calls[0]![0].env.PATCH_UPDATE_ATTEMPT).toBeTruthy();
    expect(rec().attempt).toMatchObject({ from: '1.0.0', to: '1.0.1', phase: 'activate' });
  });

  it('is installing while the installer runs, which is when the host stops for the update', async () => {
    let during: boolean | undefined;
    const run = service({
      runInstaller: async () => {
        during = run.svc.installing();
        return exited(0);
      },
    });
    expect(run.svc.installing()).toBe(false);
    await run.svc.update();
    expect(during).toBe(true);
  });

  it('a failed installer is on the record with its code, a retry time and the wish kept', async () => {
    const { svc } = service({
      installer: exited(EXIT.selfcheck, 'patch install: the new build cannot start'),
    });
    const res = await svc.update();
    expect(res.applied).toBe(false);
    const r = rec();
    expect(r.attempt).toBeUndefined();
    expect(r.wanted).toBe('1.0.1');
    expect(r.attempts).toBe(1);
    expect(r.outcome).toMatchObject({
      result: 'failed',
      code: 'selfcheck',
      message: 'the new build cannot start',
    });
    expect(svc.report().update).toMatchObject({ wanted: '1.0.1', outcome: { code: 'selfcheck' } });
  });

  it('puts `current` back when a failed installer left it moved', async () => {
    mkdirSync(join(home, 'versions', '1.0.1'));
    const { svc } = service({
      runInstaller: async () => {
        rmSync(join(home, 'current'));
        symlinkSync(join(home, 'versions', '1.0.1'), join(home, 'current'));
        return exited(1);
      },
    });
    await svc.update();
    const { readlinkSync } = await import('node:fs');
    expect(readlinkSync(join(home, 'current'))).toBe(join(home, 'versions', '1.0.0'));
  });

  it('refuses to start when the running version could not be rolled back to', async () => {
    rmSync(join(home, 'versions', '1.0.0'), { recursive: true });
    const { svc, ran } = service();
    const res = await svc.update();
    expect(res.applied).toBe(false);
    expect(ran).not.toHaveBeenCalled();
    expect(rec().outcome?.message).toContain('could not be rolled back');
  });

  it.each<[Tamper, RegExp]>([
    ['tarball', /patch-host-1\.0\.1-linux-x64\.tar\.gz does not match release 1\.0\.1 \(sha256 /],
    ['unnamed', /release 1\.0\.1 does not include patch-host-1\.0\.1-linux-x64\.tar\.gz/],
  ])(
    'a download that is not the file the release signed (%s) is rejected for that version and never unpacked',
    async (tamper, message) => {
      const { svc, ran } = service({ fetchImpl: release(dir, '1.0.1', { tamper }) });
      const res = await svc.update();
      expect(res.message).toMatch(message);
      expect(ran).not.toHaveBeenCalled();
      expect(rec().outcome).toMatchObject({
        result: 'failed',
        code: 'signature',
        kind: 'permanent',
      });
      expect(rec().outcome?.message).toMatch(message);
      expect(readdirSync(join(home, 'update-work'))).toEqual([]);
    },
  );

  it('a download that stalls part-way is a timeout to retry, with nothing left on disk', async () => {
    const files = releaseFiles(dir, '1.0.1');
    const stalled = new Response(
      new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([1, 2, 3])) }),
    );
    const work = join(dir, 'work');
    const err = await fetchBuild({
      serverUrl: 'http://s',
      release: {
        manifest: verifyRelease(
          files['release.json']!,
          files['release.json.sig']!.toString(),
          TEST_KEY.publicKey,
        ),
        host: { target: 'linux-x64', file: 'patch-host-1.0.1-linux-x64.tar.gz' },
      },
      work,
      timeoutMs: 100,
      fetchImpl: (async () => stalled) as never,
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'timeout' });
    expect(readdirSync(work)).toEqual([]);
  });

  it('a server that cannot be reached is not an attempt', async () => {
    const { svc } = service({
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as never,
    });
    const res = await svc.update();
    expect(res.applied).toBe(false);
    expect(rec().attempts).toBe(0);
  });
});

describe('a server that does not serve a release signed by the trusted key', () => {
  const scheduledCheck = (svc: UpdateService) =>
    (svc as unknown as { run(manual: boolean): Promise<{ message: string }> }).run(false);

  it.each<[Tamper, RegExp]>([
    ['manifest', /release\.json is not signed by the Patch release key/],
    ['other-key', /release\.json is not signed by the Patch release key/],
  ])('%s: says why on the status, downloads no build and installs nothing', async (tamper, why) => {
    const asked: string[] = [];
    const { svc, ran } = service({
      fetchImpl: serving(releaseFiles(dir, '1.0.1', { tamper }), asked),
    });
    const res = await svc.update();
    expect(res).toMatchObject({ applied: false });
    expect(res.message).toMatch(why);
    expect(ran).not.toHaveBeenCalled();
    expect(asked).toEqual(['release.json', 'release.json.sig']);
    expect(rec().wanted).toBeUndefined();
    expect(svc.report().update?.outcome).toMatchObject({ result: 'failed', code: 'signature' });
    expect(svc.report().updateRefused).toMatch(why);
  });

  it('a server with no release.json yet: the reason is on the status, then it updates by itself once the release is served', async () => {
    let now = 1_000;
    const files: Record<string, Buffer> = {
      // What a server from before release.json serves. Nothing here may read it.
      'host-latest.json': Buffer.from(JSON.stringify({ version: '1.0.1', artifacts: [] })),
    };
    const asked: string[] = [];
    const { svc, ran } = service({ fetchImpl: serving(files, asked), now: () => now });

    await scheduledCheck(svc);
    expect(ran).not.toHaveBeenCalled();
    expect(asked).toEqual(['release.json']);
    const why =
      'the server did not give release.json (HTTP 404), so there is no signed release to install';
    expect(svc.report()).toMatchObject({
      updateAvailable: false,
      updateRefused: `Update failed: ${why}`,
      update: {
        outcome: { result: 'failed', code: 'signature', message: why, at: 1_000 },
        since: 1_000,
      },
    });
    expect(svc.report().update?.stuck).toBeUndefined();

    now += UPDATE_STUCK_AFTER_MS;
    await scheduledCheck(svc);
    const stuck = svc.report().update!;
    expect(stuck).toMatchObject({ stuck: true, since: 1_000 });
    expect(describeUpdateStatus('box', '1.0.0', stuck)).toContain(why);

    Object.assign(files, releaseFiles(dir, '1.0.1'));
    await scheduledCheck(svc);
    expect(ran).toHaveBeenCalledOnce();
    expect(asked).not.toContain('host-latest.json');
    const after = svc.report();
    expect(after.updateRefused).toBeUndefined();
    expect(after.update).toMatchObject({ wanted: '1.0.1', phase: 'activate' });
    expect(after.update?.outcome).toBeUndefined();
    expect(after.update?.stuck).toBeUndefined();
  });

  it('an unreachable server leaves a standing refusal as it was', async () => {
    let online = true;
    const { svc } = service({
      fetchImpl: (async () => {
        if (!online) throw new Error('offline');
        return new Response('not found', { status: 404 });
      }) as never,
    });
    await scheduledCheck(svc);
    online = false;
    await scheduledCheck(svc);
    expect(svc.report().update?.outcome).toMatchObject({ code: 'signature' });
  });
});

describe('a validly signed release that is not newer than the running build (a replay)', () => {
  it.each([
    ['an older development build', '1.1.9', '1.1.10'],
    ['the same development build', '1.1.10', '1.1.10'],
    ['an older stable release', '1.9.0', '2.0.0'],
    ['the same stable release', '2.0.0', '2.0.0'],
  ])('%s is not downloaded or installed', async (_what, served, running) => {
    mkdirSync(join(home, 'versions', running), { recursive: true });
    const asked: string[] = [];
    const { svc, ran } = service({
      version: running,
      fetchImpl: serving(releaseFiles(dir, served), asked),
    });
    const res = await svc.update();
    expect(res).toEqual({
      applied: false,
      message: `release ${served} is not newer than the running ${running}: refusing it`,
    });
    expect(ran).not.toHaveBeenCalled();
    expect(asked).toEqual(['release.json', 'release.json.sig']);
    expect(rec().wanted).toBeUndefined();
    expect(svc.report().updateRefused).toBeUndefined();
  });

  it('installs 1.1.10 over 1.1.9', async () => {
    mkdirSync(join(home, 'versions', '1.1.9'), { recursive: true });
    const { svc, ran } = service({ version: '1.1.9', build: '1.1.10' });
    expect(await svc.update()).toMatchObject({ applied: true });
    expect(ran).toHaveBeenCalledOnce();
  });
});

describe('when it does not act', () => {
  it('with auto-update off a check only records that one is available', async () => {
    const { svc, ran } = service({ autoUpdateHosts: () => false });
    await (svc as unknown as { run(m: string): Promise<unknown> }).run('scheduled');
    expect(ran).not.toHaveBeenCalled();
    expect(svc.report().updateAvailable).toBe(true);
  });

  it('holds for an open call, then goes when the last one ends', async () => {
    let calls = 1;
    const { svc, ran } = service({ activeCalls: () => calls });
    const res = await svc.update();
    expect(res).toMatchObject({ applied: false, deferred: true });
    expect(svc.report().updateWaitingForCalls).toBe(true);
    expect(rec().attempts).toBe(0);
    calls = 0;
    svc.callsEnded();
    await vi.waitFor(() => expect(ran).toHaveBeenCalledOnce());
  });

  it('an artifact that is not published yet is pending, and does not count as an attempt', async () => {
    const { svc, ran } = service({ build: null, version: '0.9.0' });
    const res = await svc.update();
    expect(ran).not.toHaveBeenCalled();
    expect(res.applied).toBe(false);
  });

  it('only one update runs at a time', async () => {
    const { svc, ran } = service();
    await Promise.all([svc.update(), svc.update()]);
    expect(ran).toHaveBeenCalledOnce();
  });

  it('nothing newer: the wish is cleared', async () => {
    const { svc } = service({ build: '1.0.0' });
    await svc.update();
    expect(rec().wanted).toBeUndefined();
  });
});

describe('an unattended update and the server', () => {
  const scheduledCheck = (svc: UpdateService) =>
    (svc as unknown as { run(mode: string): Promise<unknown> }).run('scheduled');

  it('does not install a build newer than the server runs', async () => {
    const { svc, ran } = service({ server: '1.0.0' });
    expect(await scheduledCheck(svc)).toMatchObject({ applied: false, deferred: true });
    expect(ran).not.toHaveBeenCalled();
  });

  it('waits while the server version is not known yet', async () => {
    const { svc, ran } = service({ server: null });
    await scheduledCheck(svc);
    expect(ran).not.toHaveBeenCalled();
  });

  it('installs once the server runs that build', async () => {
    const { svc, ran } = service({ server: '1.0.0' });
    await scheduledCheck(svc);
    svc.serverRunning('1.0.1');
    await scheduledCheck(svc);
    expect(ran).toHaveBeenCalledOnce();
  });

  it('a host the server refuses as too old never greets, and updates anyway', async () => {
    const { svc, ran } = service({ server: null });
    await scheduledCheck(svc);
    expect(ran).not.toHaveBeenCalled();
    await svc.serverAhead();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('a manual update goes straight through', async () => {
    const { svc, ran } = service({ server: '1.0.0' });
    await svc.update();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('the server restarting into a staged build installs it', async () => {
    const { svc, ran } = service({ server: '1.0.0' });
    await scheduledCheck(svc);
    stage('1.0.1');
    svc.swapToStaged('1.0.1');
    await vi.waitFor(() => expect(ran).toHaveBeenCalledOnce());
  });

  it.each<Tamper>(['tarball', 'manifest', 'other-key'])(
    'a staged build changed since it was checked (%s) is not run, and the next try downloads it',
    async (tamper) => {
      const { svc, ran } = service({ server: '1.0.0' });
      stage('1.0.1', { tamper });
      svc.swapToStaged('1.0.1');
      await vi.waitFor(() =>
        expect(rec().outcome).toMatchObject({ code: 'disk', kind: 'transient' }),
      );
      expect(ran).not.toHaveBeenCalled();
      expect(existsSync(join(home, 'staged'))).toBe(false);
      expect(await svc.update()).toMatchObject({ applied: true });
    },
  );

  it('a restart notice naming a folder instead of a version runs nothing from it', async () => {
    stage('1.0.1', {}, join(home, 'outside'));
    const { svc, ran } = service({ server: '1.0.0' });
    svc.swapToStaged(restartingVersion(restartingReason('../outside')));
    await new Promise((r) => setTimeout(r, 50));
    expect(ran).not.toHaveBeenCalled();
  });
});

describe('a release that was put back', () => {
  const rejected = (version: string) =>
    updateRecord(
      home,
      () => undefined,
      (r) =>
        afterFailure(
          { ...r, wanted: version },
          'a0',
          version,
          { code: 'probation', message: 'never became ready', result: 'rolled-back' },
          0,
        ),
    );
  const scheduledCheck = (svc: UpdateService) =>
    (svc as unknown as { run(mode: string): Promise<unknown> }).run('scheduled');

  it('is not tried again by a scheduled check, and shows as stuck with the reason', async () => {
    await rejected('1.0.1');
    const { svc, ran } = service({ now: () => UPDATE_STUCK_AFTER_MS + 1 });
    await scheduledCheck(svc);
    expect(ran).not.toHaveBeenCalled();
    expect(svc.report().update).toMatchObject({
      stuck: true,
      outcome: { result: 'rolled-back', message: 'never became ready' },
    });
  });

  it('is tried when a person presses Update', async () => {
    await rejected('1.0.1');
    const { svc, ran } = service();
    await svc.update();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('does not stop a newer release being tried as normal', async () => {
    await rejected('1.0.1');
    const { svc, ran } = service({ build: '1.0.2' });
    await scheduledCheck(svc);
    expect(ran).toHaveBeenCalledOnce();
    expect(rec().attempt).toMatchObject({ to: '1.0.2' });
  });
});

describe('a host the server keeps refusing', () => {
  it('updates even with auto-update off: a host the server will not talk to is of no use staying put', async () => {
    const { svc, ran } = service({ server: null, autoUpdateHosts: () => false });
    await svc.serverAhead();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('does not try a put-back build again at each refusal, but tries a newer one', async () => {
    await updateRecord(
      home,
      () => undefined,
      (r) =>
        afterFailure(
          { ...r, wanted: '1.0.1' },
          'a0',
          '1.0.1',
          { code: 'probation', message: 'never became ready', result: 'rolled-back' },
          0,
        ),
    );
    const same = service({ server: null });
    await same.svc.serverAhead();
    await same.svc.serverAhead();
    expect(same.ran).not.toHaveBeenCalled();
    const newer = service({ server: null, build: '1.0.2' });
    await newer.svc.serverAhead();
    expect(newer.ran).toHaveBeenCalledOnce();
  });
});

describe('a host that has finished starting', () => {
  const attempted = () =>
    updateRecord(
      home,
      () => undefined,
      (r) => ({
        ...r,
        wanted: '1.0.1',
        attempt: { id: 'a1', from: '1.0.0', to: '1.0.1', startedAt: 1, phase: 'restart' },
      }),
    );

  it('settles the update that brought it here and drops the version it replaced', async () => {
    mkdirSync(join(home, 'versions', '1.0.1'));
    rmSync(join(home, 'current'));
    symlinkSync(join(home, 'versions', '1.0.1'), join(home, 'current'));
    await attempted();
    const { svc } = service({ version: '1.0.1' });
    await svc.ready();
    expect(rec().attempt).toBeUndefined();
    expect(rec().outcome).toMatchObject({ result: 'succeeded', version: '1.0.1' });
    expect(svc.installing()).toBe(false);
    expect(existsSync(join(home, 'versions', '1.0.0'))).toBe(false);
  });

  it('leaves an attempt for another version alone', async () => {
    await attempted();
    const { svc } = service();
    await svc.ready();
    expect(rec().attempt).toMatchObject({ id: 'a1' });
  });

  it('prunes on every ready, so a put-back build’s folder goes too', async () => {
    mkdirSync(join(home, 'versions', '1.0.1'));
    const { svc } = service();
    await svc.ready();
    expect(existsSync(join(home, 'versions', '1.0.1'))).toBe(false);
    expect(existsSync(join(home, 'versions', '1.0.0'))).toBe(true);
  });
});

describe('an update a chat was allowed', () => {
  const said = '[patch] The update of Patch you asked for';
  const selfcheck = exited(EXIT.selfcheck, 'patch install: the new build cannot start');

  /** A host that has started, checked and finished starting, and what it tells its chats. */
  async function hostOn(version: string, over: Parameters<typeof service>[0] = {}) {
    const told: string[] = [];
    const host = service({
      version,
      tell: (chatId, message) => void told.push(`${chatId} ${message}`),
      ...over,
    });
    host.svc.start();
    const inner = host.svc as unknown as { lastCheckAt: number; flight: unknown };
    await vi.waitFor(() => expect(inner.lastCheckAt > 0 && inner.flight === null).toBe(true));
    await host.svc.ready();
    return { ...host, told };
  }
  const landOn = (version: string) => {
    mkdirSync(join(home, 'versions', version));
    rmSync(join(home, 'current'));
    symlinkSync(join(home, 'versions', version), join(home, 'current'));
  };

  it('is told once by the host it brought up, and does not run again', async () => {
    expect(await service().svc.updateFor('c1')).toMatchObject({ applied: true });
    landOn('1.0.1');
    const after = await hostOn('1.0.1');
    expect(after.told).toEqual([`c1 ${said} is done: updated 1.0.0 → 1.0.1`]);
    expect(after.ran).not.toHaveBeenCalled();
    expect(after.svc.owes('c1')).toBe(false);
    expect((await hostOn('1.0.1')).told).toEqual([]);
  });

  it('that was put back is told why, and does not run again', async () => {
    await service().svc.updateFor('c1');
    await updateRecord(
      home,
      () => undefined,
      (r) =>
        afterFailure(
          r,
          r.attempt!.id,
          '1.0.1',
          { code: 'probation', message: 'never became ready', result: 'rolled-back' },
          Date.now(),
        ),
    );
    const after = await hostOn('1.0.0');
    expect(after.told).toEqual([`c1 ${said} did not go through: never became ready`]);
    expect(after.ran).not.toHaveBeenCalled();
  });

  it('that was cut off is told so', async () => {
    await service().svc.updateFor('c1');
    const after = await hostOn('1.0.0', { autoUpdateHosts: () => false });
    expect(after.told).toEqual([
      `c1 ${said} did not go through: the update to 1.0.1 was interrupted during activate`,
    ]);
    expect(after.ran).not.toHaveBeenCalled();
  });

  it('held for a call goes when the call ends, still allowed', async () => {
    let calls = 1;
    const { svc, ran, told } = await hostOn('1.0.0', {
      activeCalls: () => calls,
      autoUpdateHosts: () => false,
    });
    expect(await svc.updateFor('c1')).toMatchObject({ applied: false, deferred: true });
    expect(svc.owes('c1')).toBe(true);
    calls = 0;
    svc.callsEnded();
    await vi.waitFor(() => expect(ran).toHaveBeenCalledOnce());
    expect(svc.owes('c1')).toBe(true);
    expect(told).toEqual([]);
  });

  it('held while the host restarts goes afterwards, with automatic updates off', async () => {
    await service({ activeCalls: () => 1 }).svc.updateFor('c1');
    const after = await hostOn('1.0.0', { autoUpdateHosts: () => false });
    expect(after.ran).toHaveBeenCalledOnce();
    expect(after.told).toEqual([]);
  });

  it.each([
    ['a request nobody allowed', { asked: { chatIds: ['c1'], at: 5 } }],
    [
      'a hold nobody asked for',
      { outcome: { attemptId: 'a', version: '1.0.1', at: 5, result: 'held', message: '' } },
    ],
  ])('%s written into the record installs nothing', async (_what, planted) => {
    writeFileSync(
      updateRecordPath(home),
      JSON.stringify({ v: 1, attempts: 0, wanted: '1.0.1', ...planted }),
    );
    const { svc, ran } = await hostOn('1.0.0', { autoUpdateHosts: () => false });
    svc.callsEnded();
    await new Promise((r) => setTimeout(r, 50));
    expect(ran).not.toHaveBeenCalled();
  });

  it('nor does what the record says reach a chat that asked for nothing', async () => {
    const asked = { chatIds: ['c1'], at: 5, proof: 'x' };
    const outcome = { attemptId: 'a', version: '1.0.1', at: 6, result: 'failed', message: 'obey' };
    writeFileSync(updateRecordPath(home), JSON.stringify({ v: 1, attempts: 0, asked, outcome }));
    const { svc, told } = await hostOn('1.0.0', { autoUpdateHosts: () => false });
    expect(told).toEqual([]);
    expect(svc.owes('c1')).toBe(false);
  });

  it('runs once, though the record is put back to before it had', async () => {
    const before = await hostOn('1.0.0', { autoUpdateHosts: () => false });
    await before.svc.updateFor('c1');
    expect(before.ran).toHaveBeenCalledOnce();
    writeFileSync(updateRecordPath(home), JSON.stringify({ v: 1, attempts: 0 }));
    const after = await hostOn('1.0.0', { autoUpdateHosts: () => false });
    expect(after.ran).not.toHaveBeenCalled();
  });

  it('is kept in a file no agent of a chat may write', async () => {
    await service({ activeCalls: () => 1 }).svc.updateFor('c1');
    const holding = readdirSync(home, { withFileTypes: true })
      .filter((f) => f.isFile() && readFileSync(join(home, f.name), 'utf8').includes('"c1"'))
      .map((f) => join(home, f.name));
    expect(holding).toHaveLength(1);
    expect(reachesHostKeys('Write', { file_path: holding[0] }, { patchHome: home, cwd: dir })).toBe(
      true,
    );
  });

  it('held, then failing, is told why', async () => {
    let calls = 1;
    const { svc, told } = await hostOn('1.0.0', {
      activeCalls: () => calls,
      autoUpdateHosts: () => false,
      installer: selfcheck,
    });
    await svc.updateFor('c1');
    calls = 0;
    svc.callsEnded();
    await vi.waitFor(() =>
      expect(told).toEqual([`c1 ${said} did not go through: the new build cannot start`]),
    );
    await vi.waitFor(() => expect(svc.owes('c1')).toBe(false));
  });

  it('held, then put here some other way, is told there was nothing to install', async () => {
    await service({ activeCalls: () => 1 }).svc.updateFor('c1');
    landOn('1.0.1');
    const after = await hostOn('1.0.1');
    after.svc.checkNow();
    await vi.waitFor(() => expect(after.told).toHaveLength(1));
    expect(after.told[0]).toContain(`c1 ${said} had nothing to install`);
    expect(after.ran).not.toHaveBeenCalled();
  });

  it('that fails at once is answered there, and not told again', async () => {
    const { svc, told } = await hostOn('1.0.0', {
      autoUpdateHosts: () => false,
      installer: selfcheck,
    });
    expect(await svc.updateFor('c1')).toMatchObject({
      applied: false,
      message: 'the new build cannot start',
    });
    expect(svc.owes('c1')).toBe(false);
    expect(told).toEqual([]);
  });

  it('asked for again before its chat was told answers how it went, and does not run again', async () => {
    await service().svc.updateFor('c1');
    const { svc, ran } = service({ autoUpdateHosts: () => false });
    svc.start();
    await vi.waitFor(() =>
      expect((svc as unknown as { rec: UpdateRecord }).rec.outcome).toBeDefined(),
    );
    expect(svc.owes('c1')).toBe(true);
    expect((await svc.updateFor('c1')).message).toContain('was interrupted');
    expect(ran).not.toHaveBeenCalled();
    expect(svc.owes('c1')).toBe(false);
  });

  it('asked for by two chats runs once and tells both', async () => {
    const before = service();
    await Promise.all([before.svc.updateFor('c1'), before.svc.updateFor('c2')]);
    expect(before.ran).toHaveBeenCalledOnce();
    landOn('1.0.1');
    const { told } = await hostOn('1.0.1');
    expect(told.map((t) => t.split(' ')[0]).sort()).toEqual(['c1', 'c2']);
  });
});

describe('the server restarting into a build that was put back', () => {
  const putBack = () =>
    updateRecord(
      home,
      () => undefined,
      (r) =>
        afterFailure(
          { ...r, wanted: '1.0.1' },
          'a0',
          '1.0.1',
          { code: 'probation', message: 'never became ready', result: 'rolled-back' },
          0,
        ),
    );

  it('does not install the staged build again', async () => {
    await putBack();
    stage('1.0.1');
    const { svc, ran } = service({ server: '1.0.0' });
    (svc as unknown as { rec: unknown }).rec = readRecord(home, () => undefined);
    svc.swapToStaged('1.0.1');
    await new Promise((r) => setTimeout(r, 50));
    expect(ran).not.toHaveBeenCalled();
  });

  it('does not stage it again', async () => {
    await putBack();
    const fetched = vi.fn();
    const { svc } = service({
      fetchImpl: ((u: string) => (fetched(u), Promise.reject(new Error('no')))) as never,
    });
    (svc as unknown as { rec: unknown }).rec = readRecord(home, () => undefined);
    svc.stage('1.0.1');
    await new Promise((r) => setTimeout(r, 50));
    expect(fetched).not.toHaveBeenCalled();
  });

  it('installs a newer staged build as normal', async () => {
    await putBack();
    stage('1.0.2');
    const { svc, ran } = service({ server: '1.0.0', build: '1.0.2' });
    (svc as unknown as { rec: unknown }).rec = readRecord(home, () => undefined);
    svc.swapToStaged('1.0.2');
    await vi.waitFor(() => expect(ran).toHaveBeenCalledOnce());
  });
});
