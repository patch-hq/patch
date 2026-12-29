// The release mirror fills the downloads folder from a GitHub Release channel
// (src/release-mirror.ts). GitHub is a fake `fetch` here; what is under test is
// what lands in the folder, and that a bad release leaves it untouched.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mergeHostManifests,
  mirrorOnce,
  newestDevBuild,
  planMirror,
  readAvailableRelease,
  readMirrorState,
  releaseCheckProblem,
  resetReleaseCheckProblem,
  resetReleaseListCache,
  startReleaseMirror,
  type MirrorOptions,
  type Release,
} from '../src/release-mirror.js';
import { readChannel, writeChannel } from '../src/release-channel.js';
import { createSelfUpdater } from '../src/self-update.js';
import { UpdateControl } from '../src/update-control.js';
import { build } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import {
  builtRelease,
  INSTALL_SCRIPT,
  releaseSigner,
  type ReleaseFiles,
  type ReleaseSigner,
} from './helpers/signed-release.js';

let dir: string;
let keys: string;
let signer: ReleaseSigner;
beforeAll(() => {
  keys = mkdtempSync(join(tmpdir(), 'patch-mirror-keys-'));
  signer = releaseSigner(keys);
});
afterAll(() => {
  rmSync(keys, { recursive: true, force: true });
});
beforeEach(() => {
  resetReleaseListCache();
  dir = mkdtempSync(join(tmpdir(), 'patch-mirror-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const manifest = (target: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: '1.2.3',
    gitSha: 'abc1234',
    signingPublicKey: 'KEY',
    artifacts: [{ target, sig: `SIG-${target}` }],
    ...over,
  });

/** The files of a stable release of `version`: a build's, plus `extra`, as CI signs them. */
const signed = (version: string, extra: ReleaseFiles = {}) =>
  signer.sign({ ...builtRelease(version), ...extra }, version, 'stable');

interface Published {
  tag: string;
  files: ReleaseFiles;
  prerelease: boolean;
  at: string;
}
const published = (
  files: ReleaseFiles,
  tag = 'v1.2.3',
  over: Partial<Published> = {},
): Published => ({ tag, files, prerelease: false, at: '2026-10-01T00:00:00Z', ...over });

/** A GitHub holding these releases, and the asset downloads asked of it. */
function github(...releases: Published[]) {
  const list: Release[] = releases.map((r) => ({
    tag_name: r.tag,
    draft: false,
    prerelease: r.prerelease,
    published_at: r.at,
    assets: Object.keys(r.files).map((name) => ({
      name,
      browser_download_url: `https://dl.test/${r.tag}/${name}`,
    })),
  }));
  const downloaded: string[] = [];
  const fetchImpl = (async (url: string) => {
    if (url === 'https://api.github.com/repos/o/r/releases/latest') {
      const latest = list.find((r) => !r.prerelease);
      return new Response(JSON.stringify(latest ?? {}), { status: latest ? 200 : 404 });
    }
    if (url.startsWith('https://api.github.com/repos/o/r/releases?')) {
      return new Response(JSON.stringify(list), { status: 200 });
    }
    const [tag, name] = url.replace('https://dl.test/', '').split('/') as [string, string];
    downloaded.push(name);
    const body = releases.find((r) => r.tag === tag)?.files[name];
    return body === undefined ? new Response('nope', { status: 404 }) : new Response(body);
  }) as typeof fetch;
  return { fetchImpl, downloaded };
}

const opts = (fetchImpl: typeof fetch, running = '1.0.0'): MirrorOptions => ({
  repo: 'o/r',
  channel: 'stable',
  downloadsDir: dir,
  fetchImpl,
  running,
  publicKey: signer.publicKey,
  stableKey: signer.stablePublicKey,
});
const rel = (tag: string, at: string, prerelease = false, draft = false): Release => ({
  tag_name: tag,
  draft,
  prerelease,
  published_at: at,
  assets: [],
});

/** Every file under the downloads folder and what it holds. */
const folder = (): Record<string, string> =>
  Object.fromEntries(
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((n) => statSync(join(dir, n)).isFile())
      .sort()
      .map((n) => [n, readFileSync(join(dir, n), 'utf8')]),
  );

describe('newestDevBuild', () => {
  const list = [
    rel('dev-1.0.9', '2026-10-09T00:00:00Z', true),
    rel('v1.0.0', '2026-10-01T00:00:00Z'),
    rel('v1.1.0', '2026-10-05T00:00:00Z'),
    rel('v2.0.0', '2026-10-08T00:00:00Z', false, true),
  ];
  it('is the newest development build, whatever has been promoted since', () => {
    const promotedLater = [...list, rel('v1.0.8', '2026-10-10T00:00:00Z')];
    expect(newestDevBuild(promotedLater)?.tag_name).toBe('dev-1.0.9');
  });
  it('is nothing when only stable releases are published', () => {
    expect(newestDevBuild([rel('v1.0.0', '2026-10-01T00:00:00Z')])).toBeUndefined();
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
  it('carries what hosts that read host-latest.json check, as published', () => {
    const merged = mergeHostManifests([
      JSON.parse(manifest('linux-x64')),
      JSON.parse(manifest('linux-arm64')),
    ]);
    expect(merged).toMatchObject({ signingPublicKey: 'KEY' });
    expect(merged.artifacts).toContainEqual({ target: 'linux-arm64', sig: 'SIG-linux-arm64' });
  });
});

describe('mirrorOnce', () => {
  it('serves a release: artifacts, the merged host manifest, the server release and the signed manifest', async () => {
    const files = await signed('1.2.3');
    const tag = await mirrorOnce(opts(github(published(files)).fetchImpl));
    expect(tag).toBe('v1.2.3');
    expect(readFileSync(join(dir, 'patch-host-1.2.3-linux-x64.tar.gz'), 'utf8')).toBe(
      'HOST-linux-x64',
    );
    expect(readFileSync(join(dir, 'server-release', 'install.sh'), 'utf8')).toContain('#!/bin/sh');
    expect(readFileSync(join(dir, 'release.json'))).toEqual(files['release.json']);
    expect(readFileSync(join(dir, 'release.json.sig'))).toEqual(files['release.json.sig']);
    expect(readMirrorState(dir)).toMatchObject({ tag: 'v1.2.3', version: '1.2.3' });
    expect(readdirSync(dir).filter((n) => n.startsWith('.mirror-'))).toEqual([]);
  });

  it('serves host-latest.json as hosts from before release.json read it: every target, with its key and signatures', async () => {
    const files = await signed('1.2.3');
    await mirrorOnce(opts(github(published(files)).fetchImpl));
    const served = JSON.parse(readFileSync(join(dir, 'host-latest.json'), 'utf8'));
    const x64 = JSON.parse(files['host-latest-linux-x64.json']!.toString());
    expect(served.signingPublicKey).toBe(x64.signingPublicKey);
    expect(served.artifacts.map((a: { target: string }) => a.target).sort()).toEqual([
      'linux-arm64',
      'linux-x64',
    ]);
    expect(served.artifacts).toContainEqual(x64.artifacts[0]);
    expect(x64.artifacts[0].sig).toBeTruthy();
    expect(existsSync(join(dir, 'patch-host-1.2.3-linux-x64.tar.gz.sig'))).toBe(true);
    expect(existsSync(join(dir, 'server-release', 'patch-server.tar.gz.sha256'))).toBe(true);
  });

  it('serves the phone update manifest, but leaves the files it names on the release', async () => {
    const files = await signed('1.2.3', {
      'mobile-update.json': '{"runtimeVersion":"0.1.6","manifest":"{}"}',
      'mobile-update-0123456789abcdef0123456789abcdef.bundle': 'JS',
    });
    await mirrorOnce(opts(github(published(files)).fetchImpl));
    expect(readFileSync(join(dir, 'mobile-update.json'), 'utf8')).toContain('0.1.6');
    expect(readdirSync(dir).some((n) => n.startsWith('mobile-update-'))).toBe(false);
  });

  it('serves both desktop feeds and the web bundle description, but not the fixed-name copies a stable release adds for the website', async () => {
    const files = {
      ...(await signed('1.2.3', {
        'latest-mac.yml': 'version: 1.2.3\n',
        'Patch-1.2.3-arm64-mac.zip': 'MAC',
        'latest-linux.yml': 'version: 1.2.3\n',
        'Patch-1.2.3-x86_64.AppImage': 'LINUX',
        'desktop-linux-latest.json': '{"version":"1.2.3"}',
        'web-bundle.json': '{"version":"1.2.3","files":[]}',
        'patch-1.2.3.apk': 'APK',
      })),
      // Added by the promotion, after signing: the signed manifest does not name them.
      'Patch-mac-arm64.zip': 'MAC',
      'Patch-mac-arm64.dmg': 'DMG',
      'Patch-linux-x86_64.AppImage': 'LINUX',
      'Patch-android.apk': 'APK',
    };
    await mirrorOnce(opts(github(published(files)).fetchImpl));
    for (const n of [
      'latest-linux.yml',
      'Patch-1.2.3-x86_64.AppImage',
      'desktop-linux-latest.json',
      'web-bundle.json',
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
    const files = await signed('1.2.3', {
      'patch-tv-1.2.3.apk': 'TVAPK',
      'tv-latest.json': '{"file":"patch-tv-1.2.3.apk"}',
    });
    const { fetchImpl } = github(published(files));
    await mirrorOnce(opts(fetchImpl));
    rmSync(join(dir, 'tv-latest.json'));
    expect(await mirrorOnce(opts(fetchImpl))).toBe('v1.2.3');
    expect(readFileSync(join(dir, 'tv-latest.json'), 'utf8')).toContain('patch-tv-1.2.3.apk');
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
  });

  it('takes the release of the version it serves that brings its Mac app, and fetches nothing else again', async () => {
    const app = (version: string) => ({
      [`Patch-${version}-arm64-mac.zip`]: `ZIP ${version}`,
      'desktop-latest.json': `{"file":"Patch-${version}-arm64-mac.zip"}`,
      'patch-1.2.3.apk': 'APK',
    });
    const dev = (f: typeof fetch) => ({ ...opts(f, '1.2.3'), channel: 'dev' as const });
    const first = published(await signed('1.2.3', app('1.2.2')), 'dev-1.2.3', { prerelease: true });
    await mirrorOnce(dev(github(first).fetchImpl));
    resetReleaseListCache();
    const second = published(await signed('1.2.3', app('1.2.3')), 'dev-1.2.3-mac', {
      prerelease: true,
      at: '2026-10-01T00:30:00Z',
    });
    const { fetchImpl, downloaded } = github(first, second);
    expect(await mirrorOnce(dev(fetchImpl))).toBe('dev-1.2.3-mac');
    expect(readFileSync(join(dir, 'Patch-1.2.3-arm64-mac.zip'), 'utf8')).toBe('ZIP 1.2.3');
    expect(readFileSync(join(dir, 'desktop-latest.json'), 'utf8')).toContain('Patch-1.2.3');
    expect(readFileSync(join(dir, 'patch-1.2.3.apk'), 'utf8')).toBe('APK');
    expect(downloaded.filter((n) => !n.startsWith('host-latest-')).sort()).toEqual([
      'Patch-1.2.3-arm64-mac.zip',
      'desktop-latest.json',
      'release.json',
      'release.json.sig',
    ]);
  });

  it("a new host is given the mirrored release's install script, not one left in the folder before it", async () => {
    writeFileSync(join(dir, 'install.sh'), 'an old script');
    await mirrorOnce(opts(github(published(await signed('1.2.3'))).fetchImpl));
    const data = mkdtempSync(join(tmpdir(), 'patch-mirror-data-'));
    vi.stubEnv('PATCH_DOWNLOADS_DIR', dir);
    const app = await build({
      logger: false,
      registry: Registry.load(data),
      hostLink: new InProcessHostLink(),
    });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/daemon/install.sh' });
      expect([res.statusCode, res.body]).toEqual([200, INSTALL_SCRIPT]);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      rmSync(data, { recursive: true, force: true });
    }
  });

  it('a served file that is not what the release was signed over is fetched again', async () => {
    const files = await signed('1.2.3', { 'patch-1.2.3.apk': 'APK', 'tv-latest.json': '{}' });
    const { fetchImpl } = github(published(files));
    await mirrorOnce(opts(fetchImpl));
    writeFileSync(join(dir, 'patch-1.2.3.apk'), 'damaged');
    rmSync(join(dir, 'tv-latest.json'));
    await mirrorOnce(opts(fetchImpl));
    expect(readFileSync(join(dir, 'patch-1.2.3.apk'), 'utf8')).toBe('APK');
  });

  it('serves a release that carries Patch Voice, and one that does not', async () => {
    await mirrorOnce(opts(github(published(await signed('1.2.3'))).fetchImpl));
    expect(existsSync(join(dir, 'android-voice-latest.json'))).toBe(false);
    const files = await signed('1.2.4', {
      'patch-voice-1.2.4.apk': 'VOICEAPK',
      'android-voice-latest.json': '{"file":"patch-voice-1.2.4.apk"}',
    });
    resetReleaseListCache();
    await mirrorOnce(opts(github(published(files, 'v1.2.4')).fetchImpl));
    expect(readFileSync(join(dir, 'patch-voice-1.2.4.apk'), 'utf8')).toBe('VOICEAPK');
    expect(readFileSync(join(dir, 'android-voice-latest.json'), 'utf8')).toContain('patch-voice');
  });

  it('does nothing, and downloads nothing, when the release is already served', async () => {
    const { fetchImpl, downloaded } = github(published(await signed('1.2.3')));
    await mirrorOnce(opts(fetchImpl));
    downloaded.length = 0;
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
    expect(downloaded).toEqual([]);
  });

  it('mirrors the release this server is itself running, so it can serve its own hosts', async () => {
    const { fetchImpl } = github(published(await signed('1.2.3')));
    expect(await mirrorOnce(opts(fetchImpl, '1.2.3'))).toBe('v1.2.3');
  });

  it('peekOnly notes the signed version on offer and mirrors nothing', async () => {
    // The tag is not what is believed.
    const { fetchImpl, downloaded } = github(published(await signed('1.2.3'), 'v7.7.7'));
    expect(await mirrorOnce({ ...opts(fetchImpl), peekOnly: true })).toBeNull();
    expect(readMirrorState(dir)).toBeNull();
    expect(existsSync(join(dir, 'host-latest.json'))).toBe(false);
    expect(readAvailableRelease(dir)).toMatchObject({ tag: 'v7.7.7', version: '1.2.3' });
    expect(downloaded.sort()).toEqual(['release.json', 'release.json.sig']);
    await mirrorOnce({ ...opts(fetchImpl), peekOnly: true });
    expect(downloaded).toHaveLength(2);
  });

  it('a download that fails changes nothing and the next check tries again', async () => {
    const working = github(published(await signed('1.2.3')));
    const flaky = (async (url: string, init?: RequestInit) =>
      url.endsWith('patch-host-1.2.3-linux-x64.tar.gz')
        ? new Response('boom', { status: 500 })
        : working.fetchImpl(url, init)) as typeof fetch;
    await expect(mirrorOnce(opts(flaky))).rejects.toThrow(/500/);
    expect(readMirrorState(dir)).toBeNull();
    expect(await mirrorOnce(opts(working.fetchImpl))).toBe('v1.2.3');
  });

  it('a truncated state file is reported and treated as nothing mirrored, not a fault every tick', async () => {
    writeFileSync(join(dir, 'release-mirror.json'), '{"tag":"v1.2');
    const logs: string[] = [];
    const { fetchImpl } = github(published(await signed('1.2.3')));
    expect(await mirrorOnce({ ...opts(fetchImpl), log: (m) => logs.push(m) })).toBe('v1.2.3');
    expect(logs.join(' ')).toMatch(/release-mirror\.json is corrupt/);
    expect(readMirrorState(dir)).toMatchObject({ tag: 'v1.2.3' });
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('a channel with no release yet is quiet', async () => {
    const { fetchImpl } = github(
      published(await signed('1.2.3'), 'dev-1.2.3', { prerelease: true }),
    );
    expect(await mirrorOnce(opts(fetchImpl))).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('the dev channel follows a prerelease', async () => {
    const { fetchImpl } = github(
      published(await signed('1.2.3'), 'dev-1.2.3', { prerelease: true }),
    );
    expect(await mirrorOnce({ ...opts(fetchImpl), channel: 'dev' })).toBe('dev-1.2.3');
  });
});

describe('a release that must not be served', () => {
  // A server running and serving 1.2.3 is offered 1.2.4 in each broken form.
  const other = () => releaseSigner(mkdtempSync(join(keys, 'other-')));
  const cases: [
    string,
    RegExp,
    (good: Record<string, Buffer>) => Promise<ReleaseFiles> | ReleaseFiles,
  ][] = [
    [
      'a tampered server tarball',
      /patch-server\.tar\.gz does not match release 1\.2\.4/,
      (good) => ({ ...good, 'patch-server.tar.gz': 'TAMPERED' }),
    ],
    [
      'a tampered host tarball',
      /patch-host-1\.2\.4-linux-arm64\.tar\.gz does not match release 1\.2\.4/,
      (good) => ({ ...good, 'patch-host-1.2.4-linux-arm64.tar.gz': 'TAMPERED' }),
    ],
    [
      'a host manifest changed after signing',
      /host-latest-linux-x64\.json does not match release 1\.2\.4/,
      (good) => ({
        ...good,
        'host-latest-linux-x64.json': good['host-latest-linux-x64.json']!.toString().replace(
          /"signingPublicKey": "[^"]+"/,
          '"signingPublicKey": "ATTACKER"',
        ),
      }),
    ],
    [
      'a development build published as a stable release',
      /release v1\.2\.4 is not signed as stable/,
      () => signer.sign(builtRelease('1.2.4'), '1.2.4'),
    ],
    [
      'a release called stable that only the release key signed',
      /release v1\.2\.4 is not signed as stable/,
      (good) => ({
        ...good,
        'release.json.sig': good['release.json.sig']!.toString().replace(
          /(?<=END SSH SIGNATURE-----\n)[\s\S]+$/,
          '',
        ),
      }),
    ],
    [
      'a release signed with another key',
      /not signed by the Patch release key/,
      () => other().sign(builtRelease('1.2.4'), '1.2.4'),
    ],
    [
      'a signed manifest edited afterwards',
      /not signed by the Patch release key/,
      (good) => ({
        ...good,
        'release.json': good['release.json']!.toString().replace('"1.2.4"', '"1.2.5"'),
      }),
    ],
    [
      'a release with no release.json',
      /v1\.2\.4 carries no signed release\.json/,
      ({ 'release.json': _m, 'release.json.sig': _s, ...rest }) => rest,
    ],
    [
      'a release.json with no signature beside it',
      /v1\.2\.4 carries no signed release\.json/,
      ({ 'release.json.sig': _s, ...rest }) => rest,
    ],
    [
      'a file the signed manifest does not name',
      /release 1\.2\.4 does not include extra-latest\.json/,
      (good) => ({ ...good, 'extra-latest.json': '{"file":"evil.apk"}' }),
    ],
  ];

  it.each(cases)(
    '%s is refused, and the downloads folder and the installed server stay as they were',
    async (_name, why, breakIt) => {
      await mirrorOnce(opts(github(published(await signed('1.2.3'))).fetchImpl, '1.2.3'));
      const before = folder();
      resetReleaseListCache();

      // Its own server, not the bytes already served: those would not be fetched at all.
      const good = signer.sign(builtRelease('1.2.4', 'SERVER 1.2.4'), '1.2.4', 'stable');
      const bad = await breakIt(await good);
      await expect(
        mirrorOnce(opts(github(published(bad, 'v1.2.4')).fetchImpl, '1.2.3')),
      ).rejects.toThrow(why);
      expect(folder()).toEqual(before);

      const launches: string[] = [];
      await createSelfUpdater({
        home: join(dir, 'home'),
        downloadsDir: dir,
        running: '1.2.3',
        publicKey: signer.publicKey,
        control: new UpdateControl({ dataDir: null }),
        log: () => undefined,
        logError: () => undefined,
        launch: async (installer) => void launches.push(installer),
      })();
      expect(launches).toEqual([]);
    },
  );

  it('is not served to a server with nothing in its folder either', async () => {
    const bad = { ...(await signed('1.2.3')), 'patch-server.tar.gz': 'TAMPERED' };
    await expect(mirrorOnce(opts(github(published(bad)).fetchImpl))).rejects.toThrow(
      /does not match release/,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it('is reported once as an error, and is what the check status says', async () => {
    const { 'release.json': _m, ...unsigned } = await signed('1.2.3');
    const errors: string[] = [];
    const stop = startReleaseMirror(
      {
        ...opts(github(published(unsigned)).fetchImpl),
        channel: () => 'stable',
        logError: (m) => errors.push(m),
      },
      10,
    );
    await new Promise((r) => setTimeout(r, 100));
    stop();
    expect(errors).toEqual([
      'release mirror FAILED: release v1.2.3 carries no signed release.json: it cannot be verified, refusing it',
    ]);
    expect(releaseCheckProblem()).toMatch(/carries no signed release\.json/);
    resetReleaseCheckProblem();
  });
});

describe('never going backwards', () => {
  // What is compared is the version inside the signed manifest. A tag is GitHub's to set.
  const dev = (files: ReleaseFiles, version: string, at: string) =>
    published(files, `dev-${version}`, { prerelease: true, at });
  const onDev = (fetchImpl: typeof fetch, running: string): MirrorOptions => ({
    ...opts(fetchImpl, running),
    channel: 'dev',
  });
  const check = async (o: MirrorOptions) => {
    resetReleaseListCache();
    return mirrorOnce(o);
  };

  it('development builds compare numerically: 1.1.10 follows 1.1.9, and 1.1.9 never follows 1.1.10', async () => {
    const nine = dev(await signed('1.1.9'), '1.1.9', '2026-10-01T00:00:00Z');
    const ten = dev(await signed('1.1.10'), '1.1.10', '2026-10-02T00:00:00Z');
    expect(await check(onDev(github(nine).fetchImpl, '1.1.9'))).toBe('dev-1.1.9');
    expect(await check(onDev(github(nine, ten).fetchImpl, '1.1.9'))).toBe('dev-1.1.10');
    expect(readMirrorState(dir)?.version).toBe('1.1.10');
    const before = folder();
    // 1.1.9 published again, later, so it is the one the channel offers.
    const again = { ...nine, at: '2026-10-03T00:00:00Z' };
    await expect(check(onDev(github(again, ten).fetchImpl, '1.1.9'))).rejects.toThrow(
      /signed as 1\.1\.9, older than the 1\.1\.10 this server already serves/,
    );
    expect(folder()).toEqual(before);
  });

  it('a stable tag v1.1.42 is mirrored as the 1.1.42 its manifest is signed as', async () => {
    const { fetchImpl } = github(published(await signed('1.1.42'), 'v1.1.42'));
    expect(await check(opts(fetchImpl, '1.1.40'))).toBe('v1.1.42');
    expect(readMirrorState(dir)).toMatchObject({ tag: 'v1.1.42', version: '1.1.42' });
  });

  it('a server on dev at 1.1.50 is not offered a stable 1.1.42 promoted later, and stays where it is', async () => {
    const fifty = dev(await signed('1.1.50'), '1.1.50', '2026-10-01T00:00:00Z');
    await check(onDev(github(fifty).fetchImpl, '1.1.50'));
    const before = folder();
    const stable = published(await signed('1.1.42'), 'v1.1.42', { at: '2026-10-05T00:00:00Z' });
    expect(await check(onDev(github(fifty, stable).fetchImpl, '1.1.50'))).toBeNull();
    expect(folder()).toEqual(before);
  });

  it('a server on dev at 1.1.50 offered 1.1.42 as a later development build refuses it and says why', async () => {
    const fifty = dev(await signed('1.1.50'), '1.1.50', '2026-10-01T00:00:00Z');
    await check(onDev(github(fifty).fetchImpl, '1.1.50'));
    const before = folder();
    const older = dev(await signed('1.1.42'), '1.1.42', '2026-10-05T00:00:00Z');
    await expect(check(onDev(github(fifty, older).fetchImpl, '1.1.50'))).rejects.toThrow(
      'release dev-1.1.42 is signed as 1.1.42, older than the 1.1.50 this server runs: refusing it',
    );
    expect(folder()).toEqual(before);
  });

  it('a server that has not mirrored anything is still not taken below the version it runs', async () => {
    const stable = published(await signed('1.1.42'), 'v1.1.42');
    await expect(check(opts(github(stable).fetchImpl, '1.1.50'))).rejects.toThrow(
      /older than the 1\.1\.50 this server runs/,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it('switching dev to stable: the same build under its stable tag is already served, an older stable is refused, a newer one is taken', async () => {
    const built = await signer.sign(builtRelease('1.1.42'), '1.1.42');
    const asDev = dev(built, '1.1.42', '2026-10-01T00:00:00Z');
    await check(onDev(github(asDev).fetchImpl, '1.1.42'));
    const before = folder();

    // The promotion publishes the same files signed as stable, plus its website copies.
    const files = { ...(await signed('1.1.42')), 'Patch-android.apk': 'APK' };
    const asStable = published(files, 'v1.1.42', {
      at: '2026-10-05T00:00:00Z',
    });
    const promoted = github(asDev, asStable);
    expect(await check(opts(promoted.fetchImpl, '1.1.42'))).toBeNull();
    expect(promoted.downloaded.sort()).toEqual(['release.json', 'release.json.sig']);
    expect(readMirrorState(dir)).toMatchObject({ tag: 'v1.1.42', version: '1.1.42' });
    const { 'release-mirror.json': _then, ...then } = before;
    const { 'release-mirror.json': _now, ...now } = folder();
    expect(now).toEqual(then);

    const older = published(await signed('1.1.40'), 'v1.1.40', { at: '2026-10-06T00:00:00Z' });
    await expect(check(opts(github(older).fetchImpl, '1.1.42'))).rejects.toThrow(
      /signed as 1\.1\.40, older than the 1\.1\.42 this server runs/,
    );
    expect(readMirrorState(dir)?.version).toBe('1.1.42');

    const newer = published(await signed('1.1.51'), 'v1.1.51', { at: '2026-10-07T00:00:00Z' });
    expect(await check(opts(github(newer).fetchImpl, '1.1.42'))).toBe('v1.1.51');
  });

  it('an older signed release published again under a newer-looking tag is refused, mirrored or only looked at', async () => {
    await check(opts(github(published(await signed('1.1.50'), 'v1.1.50')).fetchImpl, '1.1.50'));
    const before = folder();
    const replay = github(
      published(await signed('1.1.42'), 'v9.9.9', { at: '2026-11-01T00:00:00Z' }),
    );
    await expect(check(opts(replay.fetchImpl, '1.1.50'))).rejects.toThrow(
      /release v9\.9\.9 is signed as 1\.1\.42, older than the 1\.1\.50/,
    );
    await expect(check({ ...opts(replay.fetchImpl, '1.1.50'), peekOnly: true })).rejects.toThrow(
      /signed as 1\.1\.42/,
    );
    expect(folder()).toEqual(before);
    expect(readAvailableRelease(dir)).toBeNull();
  });

  it('refuses rather than guesses when this server’s own version cannot be compared', async () => {
    const { fetchImpl } = github(published(await signed('1.2.3')));
    await expect(check(opts(fetchImpl, 'unstamped'))).rejects.toThrow(
      /cannot be compared with the unstamped this server runs/,
    );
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
    const inner = github(published(await signed('1.2.3'))).fetchImpl;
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
    const inner = github();
    const rels: Release[] = [];
    const conditional: (string | undefined)[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (!url.startsWith('https://api.github.com/')) return inner.fetchImpl(url, init);
      const inm = (init?.headers as Record<string, string>)['if-none-match'];
      conditional.push(inm);
      return inm ? new Response(null, { status: 304 }) : listing(rels);
    }) as typeof fetch;
    // The channel has no release: nothing to mirror, and the second check is a 304.
    const onDev: MirrorOptions = { ...opts(fetchImpl), channel: 'dev' };
    expect(await mirrorOnce(onDev)).toBeNull();
    expect(await mirrorOnce(onDev)).toBeNull();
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
  const workflow = [
    '.github/workflows/release.yml',
    '.github/workflows/mac-app.yml',
    'scripts/carry-apps.sh',
  ]
    .map((f) => readFileSync(join(import.meta.dirname, '../../..', f), 'utf8'))
    .join('\n');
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
    // Building an app and carrying one forward each stamp `release`, once per platform's own way.
    expect(workflow.match(/\.release ?=|"release":"%s"/g)?.length).toBe(2);
  });

  it('mirrors every manifest and artifact the workflow publishes', () => {
    const plan = planMirror([...published]);
    const mirrored = new Set([...plan.files, ...plan.serverRelease, ...plan.hostManifests]);
    const left = [...published].filter((n) => !mirrored.has(n));
    // Only the server's own versioned tarball is deliberately left on the release.
    expect(left.filter((n) => !/^patch-server-.+\.tar\.gz$/.test(n))).toEqual([]);
  });

  it('leaves the signed manifest to the verification that reads it first', () => {
    const plan = planMirror(['release.json', 'release.json.sig', 'web-bundle.json']);
    expect(plan).toEqual({ serverRelease: [], hostManifests: [], files: ['web-bundle.json'] });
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
