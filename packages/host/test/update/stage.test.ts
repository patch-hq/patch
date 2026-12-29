// Staging a release ahead of the server's restart (spec/11 § Updates in lockstep):
// download and verify now, install later, from disk, with the server gone.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkForUpdate } from '../../src/update/manifest.js';
import { pruneStaged, stageUpdate, stagedRelease } from '../../src/update/stage.js';
import { TEST_KEY, release } from './helpers.js';

let dir: string;
let home: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-stage-test-'));
  home = join(dir, 'home');
  mkdirSync(home);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const base = () => ({
  serverUrl: 'http://s',
  currentVersion: '0.1.0',
  target: 'linux-x64',
  patchHome: home,
  releasePublicKey: TEST_KEY.publicKey,
});

describe('stageUpdate', () => {
  it('never uses the version it is asked for as a folder', async () => {
    mkdirSync(join(dir, 'outside'));
    const res = await stageUpdate({
      ...base(),
      version: '../../outside',
      fetchImpl: release(dir, '0.2.0'),
    });
    expect(res.staged).toBe(false);
    expect(existsSync(join(dir, 'outside'))).toBe(true);
  });

  it('downloads and verifies the build and keeps it without installing', async () => {
    const res = await stageUpdate({
      ...base(),
      version: '0.2.0',
      fetchImpl: release(dir, '0.2.0'),
    });
    expect(res.staged).toBe(true);
    const staged = stagedRelease(home, '0.2.0');
    expect(await checkForUpdate({ ...base(), ...staged! })).toMatchObject({
      available: true,
      version: '0.2.0',
    });
  });

  it('refuses a build whose digest does not match, and keeps nothing', async () => {
    const res = await stageUpdate({
      ...base(),
      version: '0.2.0',
      fetchImpl: release(dir, '0.2.0', { tamper: 'tarball' }),
    });
    expect(res.staged).toBe(false);
    expect(res.message).toMatch(/does not match release 0\.2\.0/);
    expect(stagedRelease(home, '0.2.0')).toBeNull();
    expect(existsSync(join(home, 'staged', '0.2.0'))).toBe(false);
  });

  it('refuses a release at or below the running version, however validly signed', async () => {
    const res = await stageUpdate({
      ...base(),
      currentVersion: '0.2.0',
      version: '0.2.0',
      fetchImpl: release(dir, '0.2.0'),
    });
    expect(res.staged).toBe(false);
    expect(res.message).toMatch(/not newer than the running 0\.2\.0/);
    expect(stagedRelease(home, '0.2.0')).toBeNull();
  });

  it('refuses when the server publishes a different version than the one asked for', async () => {
    const res = await stageUpdate({
      ...base(),
      version: '0.3.0',
      fetchImpl: release(dir, '0.2.0'),
    });
    expect(res.staged).toBe(false);
    expect(res.message).toMatch(/publishes 0\.2\.0, not 0\.3\.0/);
    expect(stagedRelease(home, '0.3.0')).toBeNull();
  });

  it('drops an older staged build when a newer one is staged', async () => {
    await stageUpdate({ ...base(), version: '0.2.0', fetchImpl: release(dir, '0.2.0') });
    await stageUpdate({ ...base(), version: '0.2.1', fetchImpl: release(dir, '0.2.1') });
    expect(stagedRelease(home, '0.2.0')).toBeNull();
    expect(stagedRelease(home, '0.2.1')).not.toBeNull();
  });
});

describe('pruneStaged', () => {
  it('removes staged builds at or below the running version, keeps newer ones', async () => {
    await stageUpdate({ ...base(), version: '0.2.0', fetchImpl: release(dir, '0.2.0') });
    pruneStaged(home, '0.2.0');
    expect(stagedRelease(home, '0.2.0')).toBeNull();
    await stageUpdate({ ...base(), version: '0.2.1', fetchImpl: release(dir, '0.2.1') });
    pruneStaged(home, '0.2.0');
    expect(stagedRelease(home, '0.2.1')).not.toBeNull();
  });
});
