// The release mirror fills the downloads folder from a GitHub Release channel
// (src/release-mirror.ts). GitHub is a fake `fetch` here; what is under test is
// what lands in the folder, and that a bad release leaves it untouched.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAvailableRelease } from '../src/release-mirror.js';
import {
  mergeHostManifests,
  mirrorOnce,
  planMirror,
  parseChecksum,
  readMirrorState,
  resetReleaseListCache,
  selectRelease,
  startReleaseMirror,
  type Release,
} from '../src/release-mirror.js';
import { readChannel, writeChannel } from '../src/release-channel.js';

let dir: string;
beforeEach(() => {
  resetReleaseListCache();
  dir = mkdtempSync(join(tmpdir(), 'patch-mirror-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const manifest = (target: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: '1.2.3',
    gitSha: 'abc1234',
    signingPublicKey: 'KEY',
    artifacts: [{ target }],
    ...over,
  });

/** A release's files by name, and a fetch that serves them. */
function github(files: Record<string, string>, over: Partial<Release> = {}, extra: Release[] = []) {
  const release: Release = {
    tag_name: 'v1.2.3',
    draft: false,
    prerelease: false,
    published_at: '2026-10-01T00:00:00Z',
    assets: Object.keys(files).map((name) => ({
      name,
      browser_download_url: `https://dl.test/${name}`,
    })),
    ...over,
  };
  const fetchImpl = (async (url: string) => {
    if (url.startsWith('https://api.github.com/repos/o/r/releases')) {
      return new Response(JSON.stringify([release, ...extra]), { status: 200 });
    }
    const name = url.replace('https://dl.test/', '');
    return name in files ? new Response(files[name]) : new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl };
}

const GOOD = (): Record<string, string> => ({
  'patch-server.tar.gz': 'SERVER-TARBALL',
  'patch-server.tar.gz.sha256': `${sha('SERVER-TARBALL')}  patch-server.tar.gz\n`,
  'install.sh': '#!/bin/sh\n',
  'patch-host-1.2.3-linux-x64.tar.gz': 'X64',
  'patch-host-1.2.3-linux-x64.tar.gz.sig': 'SIG-X64',
  'patch-host-1.2.3-linux-arm64.tar.gz': 'ARM',
  'patch-host-1.2.3-linux-arm64.tar.gz.sig': 'SIG-ARM',
  'host-latest-linux-x64.json': manifest('linux-x64'),
  'host-latest-linux-arm64.json': manifest('linux-arm64'),
});

const opts = (fetchImpl: typeof fetch) => ({
  repo: 'o/r',
  channel: 'stable' as const,
  downloadsDir: dir,
  fetchImpl,
});
const rel = (tag: string, at: string, prerelease = false, draft = false): Release => ({
  tag_name: tag,
  draft,
  prerelease,
  published_at: at,
  assets: [],
});

describe('selectRelease', () => {
  const list = [
    rel('dev-1.0.9', '2026-10-09T00:00:00Z', true),
    rel('v1.0.0', '2026-10-01T00:00:00Z'),
    rel('v1.1.0', '2026-10-05T00:00:00Z'),
    rel('v2.0.0', '2026-10-08T00:00:00Z', false, true),
  ];
  it('stable ignores prereleases and drafts and takes the newest of the rest', () => {
    expect(selectRelease(list, 'stable')?.tag_name).toBe('v1.1.0');
  });
  it('dev takes the newest published release of any kind', () => {
    expect(selectRelease(list, 'dev')?.tag_name).toBe('dev-1.0.9');
  });
  it('a channel with nothing in it follows nothing', () => {
    expect(selectRelease([rel('dev-1', '2026-10-01T00:00:00Z', true)], 'stable')).toBeNull();
  });
});

describe('mergeHostManifests', () => {
  it('one manifest holding every target of one build', () => {
    const merged = mergeHostManifests([
      JSON.parse(manifest('linux-x64')),
      JSON.parse(manifest('linux-arm64')),
    ]);
    expect(merged.artifacts.map((a) => a.target).sort()).toEqual(['linux-arm64', 'linux-x64']);
  });
  it('refuses two different builds', () => {
    expect(() =>
      mergeHostManifests([
        JSON.parse(manifest('linux-x64')),
        JSON.parse(manifest('linux-arm64', { gitSha: 'zzz' })),
      ]),
    ).toThrow(/disagree/);
  });
  it('refuses two signing keys', () => {
    expect(() =>
      mergeHostManifests([
        JSON.parse(manifest('linux-x64')),
        JSON.parse(manifest('linux-arm64', { signingPublicKey: 'OTHER' })),
      ]),
    ).toThrow(/different artifact keys/);
  });
});

describe('parseChecksum', () => {
  it('reads a sha256sum line and refuses anything else', () => {
    expect(parseChecksum(`${'a'.repeat(64)}  file\n`)).toBe('a'.repeat(64));
    expect(() => parseChecksum('not a checksum')).toThrow(/not a sha256/);
  });
});

describe('mirrorOnce', () => {
  it('serves a release: artifacts, the merged host manifest and the server release', async () => {
    const tag = await mirrorOnce(opts(github(GOOD()).fetchImpl));
    expect(tag).toBe('v1.2.3');
    expect(readFileSync(join(dir, 'patch-host-1.2.3-linux-x64.tar.gz'), 'utf8')).toBe('X64');
    expect(readFileSync(join(dir, 'server-release', 'install.sh'), 'utf8')).toContain('#!/bin/sh');
    const served = JSON.parse(readFileSync(join(dir, 'host-latest.json'), 'utf8'));
    expect(served.artifacts.map((a: { target: string }) => a.target).sort()).toEqual([
      'linux-arm64',
      'linux-x64',
    ]);
    expect(readMirrorState(dir)).toMatchObject({ tag: 'v1.2.3', version: '1.2.3' });
    expect(readdirSync(dir).filter((n) => n.startsWith('.mirror-'))).toEqual([]);
  });

  it('serves the phone update manifest, but leaves the files it names on the release', async () => {
    const files = {
      ...GOOD(),
      'mobile-update.json': '{"runtimeVersion":"0.1.6"}',
      'mobile-update-0123456789abcdef0123456789abcdef.bundle': 'JS',
    };
    await mirrorOnce(opts(github(files).fetchImpl));
    expect(readFileSync(join(dir, 'mobile-update.json'), 'utf8')).toContain('0.1.6');
    expect(readdirSync(dir).some((n) => n.startsWith('mobile-update-'))).toBe(false);
  });

  it('serves both desktop feeds, but not the fixed-name copies a stable release carries for the website', async () => {
    const files = {
      ...GOOD(),
      'latest-mac.yml': 'version: 1.2.3\n',
      'Patch-1.2.3-arm64-mac.zip': 'MAC',
      'latest-linux.yml': 'version: 1.2.3\n',
      'Patch-1.2.3-x86_64.AppImage': 'LINUX',
      'desktop-linux-latest.json': '{"version":"1.2.3"}',
      'patch-1.2.3.apk': 'APK',
      'Patch-mac-arm64.zip': 'MAC',
      'Patch-mac-arm64.dmg': 'DMG',
      'Patch-linux-x86_64.AppImage': 'LINUX',
      'Patch-android.apk': 'APK',
    };
    await mirrorOnce(opts(github(files).fetchImpl));
    for (const n of [
      'latest-linux.yml',
      'Patch-1.2.3-x86_64.AppImage',
      'desktop-linux-latest.json',
    ])
      expect(existsSync(join(dir, n))).toBe(true);
    for (const n of [
      'Patch-mac-arm64.zip',
      'Patch-mac-arm64.dmg',
      'Patch-linux-x86_64.AppImage',
      'Patch-android.apk',
    ])
      expect(existsSync(join(dir, n))).toBe(false);
  });

  it('mirrors a served release again when it was mirrored by code that copied less', async () => {
    // The TV's sidecar, as dev-1.1.2373 lost it: its tag was recorded as done by
    // a server that did not yet serve tv-latest.json.
    const files = {
      ...GOOD(),
      'patch-tv-1.2.3.apk': 'TVAPK',
      'tv-latest.json': '{"file":"patch-tv-1.2.3.apk"}',
    };
    const { fetchImpl } = github(files);
    await mirrorOnce(opts(fetchImpl));
    rmSync(join(dir, 'tv-latest.json'));
    expect(await mirrorOnce(opts(fetchImpl))).toBe('v1.2.3');
    expect(readFileSync(join(dir, 'tv-latest.json'), 'utf8')).toContain('patch-tv-1.2.3.apk');
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
  });

  it('mirrors the Patch Voice APK and its sidecar when a release carries them, and a release without them is still mirrored', async () => {
    const without = github(GOOD());
    await mirrorOnce(opts(without.fetchImpl));
    expect(existsSync(join(dir, 'android-voice-latest.json'))).toBe(false);
  });

  it('serves a release that carries Patch Voice', async () => {
    const files = {
      ...GOOD(),
      'patch-voice-1.2.3.apk': 'VOICEAPK',
      'android-voice-latest.json': '{"file":"patch-voice-1.2.3.apk"}',
    };
    await mirrorOnce(opts(github(files).fetchImpl));
    expect(readFileSync(join(dir, 'patch-voice-1.2.3.apk'), 'utf8')).toBe('VOICEAPK');
    expect(readFileSync(join(dir, 'android-voice-latest.json'), 'utf8')).toContain('patch-voice');
  });

  it('does nothing when the release is already served', async () => {
    const { fetchImpl } = github(GOOD());
    await mirrorOnce(opts(fetchImpl));
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
  });

  it('a tarball that does not match its checksum changes nothing', async () => {
    const bad = { ...GOOD(), 'patch-server.tar.gz': 'TAMPERED' };
    await expect(mirrorOnce(opts(github(bad).fetchImpl))).rejects.toThrow(/checksum/);
    expect(existsSync(join(dir, 'host-latest.json'))).toBe(false);
    expect(readMirrorState(dir)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('peekOnly notes the release on offer and mirrors nothing', async () => {
    expect(await mirrorOnce({ ...opts(github(GOOD()).fetchImpl), peekOnly: true })).toBeNull();
    expect(readMirrorState(dir)).toBeNull();
    expect(existsSync(join(dir, 'host-latest.json'))).toBe(false);
    expect(readAvailableRelease(dir)?.version).toBe('1.2.3');
  });

  it('a manifest that names a target with no signed artifact changes nothing', async () => {
    const files = GOOD();
    delete files['patch-host-1.2.3-linux-arm64.tar.gz.sig'];
    await expect(mirrorOnce(opts(github(files).fetchImpl))).rejects.toThrow(/linux-arm64/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a download that fails changes nothing and the next check tries again', async () => {
    const files = GOOD();
    const broken = github(files);
    const flaky = (async (url: string, init?: RequestInit) =>
      url.endsWith('patch-host-1.2.3-linux-x64.tar.gz')
        ? new Response('boom', { status: 500 })
        : broken.fetchImpl(url, init)) as typeof fetch;
    await expect(mirrorOnce(opts(flaky))).rejects.toThrow(/500/);
    expect(readMirrorState(dir)).toBeNull();
    expect(await mirrorOnce(opts(broken.fetchImpl))).toBe('v1.2.3');
  });

  it('a truncated state file is reported and treated as nothing mirrored, not a fault every tick', async () => {
    writeFileSync(join(dir, 'release-mirror.json'), '{"tag":"v1.2');
    const logs: string[] = [];
    const { fetchImpl } = github(GOOD());
    expect(await mirrorOnce({ ...opts(fetchImpl), log: (m) => logs.push(m) })).toBe('v1.2.3');
    expect(logs.join(' ')).toMatch(/release-mirror\.json is corrupt/);
    expect(readMirrorState(dir)).toMatchObject({ tag: 'v1.2.3' });
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('a channel with no release yet is quiet', async () => {
    const { fetchImpl } = github(GOOD(), { prerelease: true });
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('the dev channel follows a prerelease', async () => {
    const { fetchImpl } = github(GOOD(), { prerelease: true, tag_name: 'dev-1.2.3' });
    expect(await mirrorOnce({ ...opts(fetchImpl), channel: 'dev' })).toBe('dev-1.2.3');
  });
});

describe('a repository with no published releases', () => {
  it('is quiet, not a fault', async () => {
    const logs: string[] = [];
    const notFound = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    expect(await mirrorOnce({ ...opts(notFound), log: (m) => logs.push(m) })).toBeNull();
    expect(logs.join(' ')).toMatch(/no published releases/);
    expect(readdirSync(dir)).toEqual([]);
  });
  it('but any other failure to list is an error', async () => {
    const down = (async () => new Response('x', { status: 503 })) as typeof fetch;
    await expect(mirrorOnce(opts(down))).rejects.toThrow(/503/);
  });
});

describe('the channel an operator chooses', () => {
  it('is stable until someone says otherwise, and is kept in a file', () => {
    expect(readChannel(dir)).toBe('stable');
    expect(writeChannel(dir, 'dev')).toBe('dev');
    expect(readChannel(dir)).toBe('dev');
    expect(writeChannel(dir, 'off')).toBe('off');
    expect(readChannel(dir)).toBe('off');
  });
  it('refuses a channel that does not exist, and a file that says one', () => {
    expect(() => writeChannel(dir, 'beta')).toThrow(/not a channel/);
    writeFileSync(join(dir, 'release-channel'), 'beta\n');
    expect(() => readChannel(dir)).toThrow(/must be one of/);
  });
});

describe('startReleaseMirror', () => {
  it('checks nothing while the channel is off, and follows a change without a restart', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    let channel: 'off' | 'stable' = 'off';
    const stop = startReleaseMirror(
      { repo: 'o/r', downloadsDir: dir, fetchImpl, channel: () => channel },
      20,
    );
    await new Promise((r) => setTimeout(r, 70));
    expect(calls).toBe(0);
    channel = 'stable';
    await new Promise((r) => setTimeout(r, 70));
    stop();
    expect(calls).toBeGreaterThan(0);
  });
});

describe('stopping the mirror', () => {
  it('a check under way when it stops does not go on to afterCheck, and none begins', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      await gate;
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    let afterChecks = 0;
    const stop = startReleaseMirror(
      {
        repo: 'o/r',
        downloadsDir: dir,
        fetchImpl,
        channel: () => 'stable',
        afterCheck: async () => {
          afterChecks += 1;
        },
      },
      10,
    );
    await new Promise((r) => setTimeout(r, 50));
    stop();
    release?.();
    await new Promise((r) => setTimeout(r, 80));
    expect(calls).toBe(1);
    expect(afterChecks).toBe(0);
  });
});

describe('talking to GitHub', () => {
  const listing = (rels: Release[], etag = '"v1"') =>
    new Response(JSON.stringify(rels), { status: 200, headers: { etag } });

  it('sends the configured token to the API, and not to asset downloads', async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    const inner = github(GOOD()).fetchImpl;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string>)?.authorization });
      return inner(url, init);
    }) as typeof fetch;
    await mirrorOnce({ ...opts(fetchImpl), env: { PATCH_GITHUB_TOKEN: 'tok' } });
    const api = seen.filter((c) => c.url.startsWith('https://api.github.com/'));
    expect(api.length).toBeGreaterThan(0);
    expect(api.every((c) => c.auth === 'Bearer tok')).toBe(true);
    expect(seen.filter((c) => !c.url.startsWith('https://api.github.com/') && c.auth)).toEqual([]);
  });

  it('asks again with the ETag and reuses the list on 304', async () => {
    const files = GOOD();
    const inner = github(files);
    const rels: Release[] = [];
    const conditional: (string | undefined)[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (!url.startsWith('https://api.github.com/')) return inner.fetchImpl(url, init);
      const inm = (init?.headers as Record<string, string>)['if-none-match'];
      conditional.push(inm);
      return inm ? new Response(null, { status: 304 }) : listing(rels);
    }) as typeof fetch;
    // The channel has no release: nothing to mirror, and the second check is a 304.
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
    expect(conditional).toEqual([undefined, '"v1"']);
  });

  it('names the reason GitHub gave when it refuses', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ message: 'Bad credentials' }), {
        status: 401,
      })) as typeof fetch;
    await expect(mirrorOnce(opts(fetchImpl))).rejects.toThrow(/answered 401: Bad credentials/);
  });

  it('says a refusal once and pauses until the quota resets', async () => {
    let calls = 0;
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response('{}', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
      });
    }) as typeof fetch;
    const errors: string[] = [];
    const infos: string[] = [];
    const stop = startReleaseMirror(
      {
        repo: 'o/r',
        downloadsDir: dir,
        fetchImpl,
        channel: () => 'stable',
        log: (m) => infos.push(m),
        logError: (m) => errors.push(m),
      },
      10,
    );
    await new Promise((r) => setTimeout(r, 100));
    stop();
    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/paused: GitHub answered 403 \(rate limited until/);
    expect(infos).toEqual([]);
  });

  it('repeats a failure that keeps happening only once', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 500 })) as typeof fetch;
    const errors: string[] = [];
    const stop = startReleaseMirror(
      {
        repo: 'o/r',
        downloadsDir: dir,
        fetchImpl,
        channel: () => 'stable',
        logError: (m) => errors.push(m),
      },
      10,
    );
    await new Promise((r) => setTimeout(r, 100));
    stop();
    expect(errors).toEqual(['release mirror FAILED: listing o/r releases answered 500']);
  });
});

describe('planMirror against the release workflow', () => {
  // Every file name the workflow can publish: the fixed names written into
  // upload-artifact paths and release steps, and the wildcard ones with a
  // sample filled in. Directory-wide uploads (`out/*`) are covered by the
  // manifest names the workflow writes into them.
  const workflow = readFileSync(
    join(import.meta.dirname, '../../../.github/workflows/release.yml'),
    'utf8',
  );
  const published = new Set<string>();
  for (const m of workflow.matchAll(
    /^\s+(?:\$\{\{ runner\.temp \}\}\/\w[\w-]*|dist\/\w+)\/([^\s*/]*\*?[^\s/]*)\s*$/gm,
  )) {
    if (m[1] && m[1] !== '*') published.add(m[1].replace('*', '1.2.3-linux-x64'));
  }
  // Manifests the build scripts write are named in the scripts, not the workflow.
  const scripts = ['build-mobile-update.mjs', 'build-tv-apk.mjs']
    .map((f) => readFileSync(join(import.meta.dirname, '../../../scripts', f), 'utf8'))
    .join('\n');
  for (const m of `${workflow}\n${scripts}`.matchAll(
    /\b(?:[\w-]+-latest(?:-[\w-]+)?\.json|latest(?:-[\w]+)?\.yml|mobile-update\.json)\b/g,
  )) {
    published.add(m[0]);
  }

  it('finds what the workflow publishes', () => {
    for (const n of [
      'tv-latest.json',
      'android-latest.json',
      'mobile-update.json',
      'latest-mac.yml',
      'desktop-latest.json',
    ])
      expect(published, n).toContain(n);
  });

  it('keeps the Mac release stamp: desktop-latest.json is mirrored, and both build paths write it', () => {
    expect(planMirror(['desktop-latest.json', 'latest-mac.yml']).files).toContain(
      'desktop-latest.json',
    );
    // The build step and the carry-forward step each stamp `release`.
    expect(workflow.match(/\.release=|"release":"%s"/g)?.length).toBe(2);
  });

  it('mirrors every manifest and artifact the workflow publishes', () => {
    const plan = planMirror([...published]);
    const mirrored = new Set([...plan.files, ...plan.serverRelease, ...plan.hostManifests]);
    const left = [...published].filter((n) => !mirrored.has(n));
    // Only the server's own versioned tarball is deliberately left on the release.
    expect(left.filter((n) => !/^patch-server-.+\.tar\.gz$/.test(n))).toEqual([]);
  });

  it('mirrors a kind it has never heard of, and leaves what is deliberately not served', () => {
    const plan = planMirror([
      'brand-new-latest.json',
      'Patch-android.apk',
      'mobile-update-0123.bundle',
      'patch-server-1.2.3.tar.gz',
    ]);
    expect(plan.files).toEqual(['brand-new-latest.json']);
  });
});
