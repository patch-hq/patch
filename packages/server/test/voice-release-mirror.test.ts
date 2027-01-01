// Patch Voice's release mirror (src/voice-release-mirror.ts): what lands in the downloads folder
// from Voice's own repository, and that nothing else does. GitHub is a fake `fetch`.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkVoiceFiles,
  mirrorVoiceOnce,
  readVoiceMirrorState,
  type VoiceMirrorOptions,
} from '../src/voice-release-mirror.js';
import { readMobileUpdate, VOICE_UPDATE_FILE } from '../src/mobile-updates.js';
import {
  builtRelease,
  releaseSigner,
  type ReleaseSigner,
  type VoiceBuild,
} from './helpers/signed-release.js';

let dir: string;
let keys: string;
let signer: ReleaseSigner;
beforeAll(() => {
  keys = mkdtempSync(join(tmpdir(), 'patch-voice-keys-'));
  signer = releaseSigner(keys);
});
afterAll(() => rmSync(keys, { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-voice-mirror-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Published {
  tag: string;
  files: Record<string, Buffer>;
  prerelease: boolean;
  at: string;
}
const release = async (
  version: string,
  over: VoiceBuild = {},
  at = '2027-01-01T00:00:00Z',
): Promise<Published> => ({
  tag: `${over.stable ? 'v' : 'dev-'}${version}`,
  files: await signer.signVoice(version, over),
  prerelease: !over.stable,
  at,
});

/** A GitHub whose `o/voice` holds these releases; asked for anything else it answers 500. */
function github(...releases: Published[]) {
  const asked: string[] = [];
  const list = releases.map((r) => ({
    tag_name: r.tag,
    draft: false,
    prerelease: r.prerelease,
    published_at: r.at,
    assets: Object.keys(r.files).map((name) => ({
      name,
      browser_download_url: `https://dl.test/${r.tag}/${name}`,
    })),
  }));
  const fetchImpl = (async (url: string) => {
    asked.push(url);
    if (url === 'https://api.github.com/repos/o/voice/releases/latest') {
      const latest = list.find((r) => !r.prerelease);
      return new Response(JSON.stringify(latest ?? {}), { status: latest ? 200 : 404 });
    }
    if (url.startsWith('https://api.github.com/repos/o/voice/releases?')) {
      return new Response(JSON.stringify(list), { status: 200 });
    }
    if (url.startsWith('https://dl.test/')) {
      const [tag, name] = url.replace('https://dl.test/', '').split('/') as [string, string];
      const body = releases.find((r) => r.tag === tag)?.files[name];
      return body === undefined ? new Response('nope', { status: 404 }) : new Response(body);
    }
    return new Response('unexpected', { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}
const opts = (fetchImpl: typeof fetch, channel: 'dev' | 'stable' = 'dev'): VoiceMirrorOptions => ({
  repo: 'o/voice',
  channel,
  downloadsDir: dir,
  fetchImpl,
  publicKey: signer.publicKey,
  stableKey: signer.stablePublicKey,
});
const names = () => readdirSync(dir).sort();

describe('mirroring a Voice release', () => {
  it('serves the APK, sidecar, bundle and signed manifest, each held to the signed digest', async () => {
    const { fetchImpl } = github(await release('0.3.2000'));
    expect(await mirrorVoiceOnce(opts(fetchImpl))).toBe('dev-0.3.2000');
    expect(names()).toEqual(
      [
        'patch-voice-0.3.2000.apk',
        'voice-latest.json',
        'voice-mobile-update.json',
        'voice-release.json',
        'voice-release.json.sig',
        'voice-release-mirror.json',
      ].sort(),
    );
    expect(JSON.parse(readFileSync(join(dir, 'voice-latest.json'), 'utf8'))).toMatchObject({
      version: '0.3.2000',
      repo: 'o/voice',
      tag: 'dev-0.3.2000',
      runtimeVersion: 'voice-0.3.39',
    });
    expect(readVoiceMirrorState(dir)?.tag).toBe('dev-0.3.2000');
    expect(readMobileUpdate(dir, VOICE_UPDATE_FILE)?.runtimeVersion).toBe('voice-0.3.39');
  });

  it('touches nothing of Patch’s own release', async () => {
    for (const n of [
      'release.json',
      'release.json.sig',
      'android-latest.json',
      'mobile-update.json',
      'patch-1.0.0.apk',
    ])
      writeFileSync(join(dir, n), `PATCH ${n}`);
    const { fetchImpl } = github(await release('0.3.2000'));
    await mirrorVoiceOnce(opts(fetchImpl));
    for (const n of [
      'release.json',
      'release.json.sig',
      'android-latest.json',
      'mobile-update.json',
      'patch-1.0.0.apk',
    ])
      expect(readFileSync(join(dir, n), 'utf8')).toBe(`PATCH ${n}`);
  });

  it('downloads nothing again for a release it already serves', async () => {
    const { fetchImpl, asked } = github(await release('0.3.2000'));
    await mirrorVoiceOnce(opts(fetchImpl));
    asked.length = 0;
    expect(await mirrorVoiceOnce(opts(fetchImpl))).toBeNull();
    expect(asked.filter((u) => u.startsWith('https://dl.test/'))).toEqual([]);
  });

  it('follows a newer release and refuses one signed as older than what it serves', async () => {
    await mirrorVoiceOnce(opts(github(await release('0.3.2000')).fetchImpl));
    await mirrorVoiceOnce(opts(github(await release('0.3.2001')).fetchImpl));
    expect(readVoiceMirrorState(dir)?.version).toBe('0.3.2001');
    await expect(
      mirrorVoiceOnce(opts(github(await release('0.3.1999')).fetchImpl)),
    ).rejects.toThrow(/older than the 0.3.2001/);
    expect(readVoiceMirrorState(dir)?.version).toBe('0.3.2001');
    expect(existsSync(join(dir, 'patch-voice-0.3.1999.apk'))).toBe(false);
  });

  it('follows only a stable-signed release on the stable channel', async () => {
    const stable = await release('0.3.2000', { stable: 'stable' });
    expect(await mirrorVoiceOnce(opts(github(stable).fetchImpl, 'stable'))).toBe('v0.3.2000');
    // A development build offered as the latest: it is not signed as stable.
    const dev = await release('0.3.2001');
    const { fetchImpl } = github({ ...dev, prerelease: false });
    await expect(mirrorVoiceOnce(opts(fetchImpl, 'stable'))).rejects.toThrow(
      /not signed as stable/,
    );
    expect(readVoiceMirrorState(dir)?.version).toBe('0.3.2000');
  });
});

describe('what is refused, leaving the folder as it was', () => {
  const refused = async (
    published: Published,
    pattern: RegExp,
    channel: 'dev' | 'stable' = 'dev',
  ) => {
    writeFileSync(join(dir, 'voice-latest.json'), 'OLD');
    await expect(mirrorVoiceOnce(opts(github(published).fetchImpl, channel))).rejects.toThrow(
      pattern,
    );
    expect(names()).toEqual(['voice-latest.json']);
    expect(readFileSync(join(dir, 'voice-latest.json'), 'utf8')).toBe('OLD');
  };

  it('a Patch release in Voice’s repository', async () => {
    const files = await signer.sign(builtRelease('1.1.2000'), '1.1.2000');
    await refused(
      { tag: 'dev-1.1.2000', files, prerelease: true, at: '2027-01-01T00:00:00Z' },
      /no voice-release.json|not of/,
    );
  });

  it('a manifest signed by another key', async () => {
    const other = releaseSigner(mkdtempSync(join(tmpdir(), 'patch-voice-other-')));
    const files = await other.signVoice('0.3.2000');
    await refused(
      { tag: 'dev-0.3.2000', files, prerelease: true, at: '2027-01-01T00:00:00Z' },
      /not signed by the Patch release key/,
    );
  });

  it('an APK that is not the one signed', async () => {
    const r = await release('0.3.2000');
    r.files['patch-voice-0.3.2000.apk'] = Buffer.from('SWAPPED');
    await refused(r, /does not match/);
  });

  it('a sidecar that is not the one signed', async () => {
    const r = await release('0.3.2000');
    r.files['voice-latest.json'] = Buffer.from(
      JSON.stringify({
        version: '0.3.2000',
        file: 'patch-voice-0.3.2000.apk',
        runtimeVersion: '0.3.39',
      }),
    );
    await refused(r, /does not match/);
  });
});

describe('checkVoiceFiles: a correctly signed release of the wrong shape is still refused', () => {
  const manifest = {
    version: '0.3.2000',
    gitSha: 'a',
    builtAt: 'b',
    files: {},
    hosts: [],
    thirdParty: {},
  };
  const sidecar = {
    version: '0.3.2000',
    file: 'patch-voice-0.3.2000.apk',
    runtimeVersion: 'voice-0.3.39',
    repo: 'o/voice',
    tag: 'dev-0.3.2000',
  };
  const update = { runtimeVersion: 'voice-0.3.39', version: '0.3.2000' };
  const check =
    (s = {}, u = {}) =>
    () =>
      checkVoiceFiles(
        manifest,
        'dev-0.3.2000',
        'o/voice',
        { ...sidecar, ...s },
        { ...update, ...u },
      );
  it('accepts the right one', () =>
    expect(check()()).toMatchObject({ file: 'patch-voice-0.3.2000.apk' }));
  it('refuses Patch’s runtime', () =>
    expect(check({ runtimeVersion: '0.3.39' }, { runtimeVersion: '0.3.39' })).toThrow(
      /does not start with voice-/,
    ));
  it('refuses another repository', () => expect(check({ repo: 'x/y' })).toThrow(/x\/y/));
  it('refuses another tag', () => expect(check({ tag: 'dev-0.3.1' })).toThrow(/dev-0.3.1/));
  it('refuses a file that is another version’s', () =>
    expect(check({ file: 'patch-voice-0.3.1.apk' })).toThrow(/names/));
  it('refuses a bundle for another runtime', () =>
    expect(check({}, { runtimeVersion: 'voice-9' })).toThrow(/update bundle/));
  it('refuses a bundle of another version', () =>
    expect(check({}, { version: '0.3.1' })).toThrow(/update bundle/));
});
