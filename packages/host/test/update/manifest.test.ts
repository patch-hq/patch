// What the server publishes and whether this host can trust it (spec/02 § Updating).
//
// The guarantees worth testing are the refusals: a release that is not signed by the trusted
// key is never read, one that is not newer is never offered, and an unreachable channel is
// never reported as "no update".

import { describe, it, expect } from 'vitest';
import { checkForUpdate } from '../../src/update/manifest.js';
import { describeUpdateRefusal } from '../../src/update/project.js';
import { TEST_KEY, releaseKey, serving, signedRelease } from './helpers.js';

const published = (version: string, targets = ['darwin-arm64']) =>
  signedRelease({
    version,
    files: {},
    hosts: targets.map((target) => ({ target, file: `${target}.tar.gz` })),
  });

const check = (
  over: Partial<Parameters<typeof checkForUpdate>[0]> & { files?: Record<string, Buffer> } = {},
) => {
  const { files = published('0.2.0'), ...rest } = over;
  return checkForUpdate({
    serverUrl: 'http://s',
    currentVersion: '0.1.0',
    target: 'darwin-arm64',
    fetchImpl: serving(files),
    releasePublicKey: TEST_KEY.publicKey,
    ...rest,
  });
};

describe('checkForUpdate', () => {
  it('reports an update when the signed release is newer', async () => {
    const res = await check();
    expect(res).toMatchObject({ available: true, version: '0.2.0' });
    expect(res.release?.host).toEqual({ target: 'darwin-arm64', file: 'darwin-arm64.tar.gz' });
  });

  it.each([
    ['the same development build', '1.1.10', '1.1.10'],
    ['an older development build, compared as numbers', '1.1.9', '1.1.10'],
    ['an older stable release', '1.2.0', '2.0.0'],
    ['the same stable release', '2.0.0', '2.0.0'],
  ])('offers nothing for %s, and it is not a failure', async (_what, served, running) => {
    const res = await check({ files: published(served), currentVersion: running });
    expect(res.available).toBe(false);
    expect(res.release).toBeUndefined();
    expect(res.failed).toBeUndefined();
    expect(res.reason).toBe(
      `release ${served} is not newer than the running ${running}: refusing it`,
    );
  });

  it('1.1.10 is newer than 1.1.9', async () => {
    const res = await check({ files: published('1.1.10'), currentVersion: '1.1.9' });
    expect(res.available).toBe(true);
  });

  it('a host run from source has no update target and says so', async () => {
    const res = await check({ target: undefined });
    expect(res.available).toBe(false);
    expect(res.reason).toContain('not running from a built artifact');
  });

  it('an unreachable channel is reported as unknown, never as "no update"', async () => {
    const res = await check({
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    expect(res).toMatchObject({ available: false, failed: 'unreachable' });
    expect(res.reason).toContain('could not reach the update channel');
  });
});

describe('a release that is not the project’s is refused, with the reason', () => {
  it('no release.json on the server, and the older manifest beside it is never asked for', async () => {
    const asked: string[] = [];
    const res = await check({
      fetchImpl: serving({ 'host-latest.json': Buffer.from('{"version":"9.9.9"}') }, asked),
    });
    expect(res).toMatchObject({ available: false, version: null, failed: 'refused' });
    expect(res.reason).toBe(
      'the server did not give release.json (HTTP 404), so there is no signed release to install',
    );
    expect(asked).toEqual(['release.json']);
  });

  it('release.json with no signature beside it', async () => {
    const { 'release.json': manifest } = published('0.2.0');
    const res = await check({ files: { 'release.json': manifest! } });
    expect(res.failed).toBe('refused');
    expect(res.reason).toContain('release.json.sig (HTTP 404)');
  });

  it('release.json changed after it was signed', async () => {
    const files = published('0.2.0');
    files['release.json'] = Buffer.from(
      files['release.json']!.toString().replace('0.2.0', '0.9.0'),
    );
    const res = await check({ files });
    expect(res).toMatchObject({ available: false, version: null, failed: 'refused' });
    expect(res.reason).toContain('not signed by the Patch release key');
  });

  it('a release signed by another key', async () => {
    const files = signedRelease(
      { version: '0.2.0', files: {}, hosts: [] },
      releaseKey().privateKey,
    );
    const res = await check({ files });
    expect(res.failed).toBe('refused');
    expect(res.reason).toContain('not signed by the Patch release key');
  });

  it('a release signed by the test key, when the key trusted is the project’s own', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      fetchImpl: serving(published('0.2.0')),
    });
    expect(res.failed).toBe('refused');
  });
});

describe('a newer build with no artifact for this target yet', () => {
  it('checkForUpdate flags it as awaiting the artifact, not as a plain refusal', async () => {
    const res = await check({ files: published('0.2.0', ['linux-x64']) });
    expect(res.available).toBe(false);
    expect(res.awaitingArtifact).toBe(true);
    expect(res.reason).toContain('no artifact for darwin-arm64');
  });

  it('an old release with no artifact is NOT awaiting (nothing newer is coming)', async () => {
    const res = await check({ files: published('0.2.0', ['linux-x64']), currentVersion: '0.2.0' });
    expect(res.awaitingArtifact).toBeFalsy();
  });
});

describe('update path: every step is bounded, a stall is reported not awaited', () => {
  /** A fetch that never answers on its own — it only ends when its signal aborts. */
  const hangingFetch = ((_url: string, init?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })) as unknown as typeof fetch;

  it('checkForUpdate gives up on a silent update channel and says it timed out', async () => {
    const res = await check({ fetchImpl: hangingFetch, timeoutMs: 50 });
    expect(res.available).toBe(false);
    expect(res.reason).toMatch(/timed out/i);
  });
});

describe('describeUpdateRefusal', () => {
  it('turns a missing artifact into plain words with no host id or target', () => {
    const text = describeUpdateRefusal('release 0.2.0 has no artifact for darwin-arm64');
    expect(text).toBe(
      "Update not ready: the new version hasn't finished building for this computer. Try again in a few minutes.",
    );
    expect(text).not.toContain('darwin');
    expect(text).not.toContain('host.update');
  });

  it('leaves other reasons readable, prefixed in plain words', () => {
    expect(describeUpdateRefusal('could not reach the update channel: boom')).toBe(
      'Update failed: could not reach the update channel: boom',
    );
  });
});
