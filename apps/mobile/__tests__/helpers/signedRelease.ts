// Releases signed the way CI signs one (scripts/sign-release.mjs), with a key made for the
// test, and the paired server that serves them. A test file trusts that key in place of the
// project's with:
//
//   vi.mock('@patch/auth/release', async () =>
//     (await import('./helpers/signedRelease')).trustTestKey(),
//   );

import { createHash, generateKeyPairSync } from 'node:crypto';
import { vi } from 'vitest';
import type * as Release from '@patch/auth/release';
// @ts-expect-error the signing script is plain JavaScript run by CI
import { sshSign } from '../../../../scripts/sign-release.mjs';
import { NativeModules, Platform } from '../stubs/react-native';
import * as FileSystem from '../stubs/expo-file-system';

const sshString = (b: Buffer | string): Buffer => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};
// One key for the file, even where a test resets the module registry.
const shared = globalThis as { __testReleaseKey?: ReturnType<typeof makeKey> };
const makeKey = () => generateKeyPairSync('ed25519');
const key = (shared.__testReleaseKey ??= makeKey());
const publicKey = `ssh-ed25519 ${Buffer.concat([
  sshString('ssh-ed25519'),
  sshString(key.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)),
]).toString('base64')}`;

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

export async function trustTestKey(): Promise<typeof Release> {
  const real = await vi.importActual<typeof Release>('@patch/auth/release');
  return {
    ...real,
    verifyRelease: (m, sig, _key, app) => real.verifyRelease(m, sig, publicKey, app),
  };
}

export function signedRelease(
  version: string,
  files: Record<string, string>,
  signWith = key.privateKey,
  /** `patch-voice` for a release of Patch Voice; none for Patch's own. */
  app?: string,
): { manifest: string; signature: string; app?: string } {
  const manifest = JSON.stringify({
    version,
    ...(app ? { app } : {}),
    gitSha: 'abc1234',
    builtAt: '2099-01-01T00:00:00.000Z',
    files: Object.fromEntries(
      Object.entries(files).map(([name, body]) => [
        name,
        { bytes: body.length, sha256: sha256Hex(body) },
      ]),
    ),
    hosts: [],
    thirdParty: {},
  });
  return {
    manifest,
    ...(app ? { app } : {}),
    signature: (sshSign as (m: Buffer, k: typeof signWith) => string)(
      Buffer.from(manifest),
      signWith,
    ),
  };
}

/** The same release signed by somebody else's key. */
export const forgedRelease = (
  version: string,
  files: Record<string, string>,
  _signWith?: unknown,
  app?: string,
) => signedRelease(version, files, makeKey().privateKey, app);

/**
 * The paired server: the APK's sidecar, and its signed release when it has one. A release of
 * Patch Voice is served under Voice's manifest name, Patch's under its own; `servedAs` puts a
 * release under the other's name, as a server would that mixed them up.
 */
export function serveRelease(
  sidecar: object,
  release: { manifest: string; signature: string; app?: string } | null,
  servedAs?: 'release' | 'voice-release',
): void {
  const name = servedAs ?? (release?.app ? 'voice-release' : 'release');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith(`/api/desktop/${name}.json`) && release)
        return new Response(release.manifest);
      if (url.endsWith(`/api/desktop/${name}.json.sig`) && release)
        return new Response(release.signature);
      if (/\/api\/download\/(android|voice)-latest\.json$/.test(url)) return Response.json(sidecar);
      return new Response('', { status: 404 });
    }),
  );
}

/** Stands in for PatchApkInstaller: hashes what the download put on disk, and records installs. */
export function fakeApkInstaller(): {
  installs: string[];
  /** The package each install was pinned to. */
  installedAs: string[];
  /** What the server sends when the APK is downloaded. */
  served: { bytes: string };
  failWith: { error: Error | null };
} {
  const fake = {
    installs: [] as string[],
    installedAs: [] as string[],
    served: { bytes: 'the real apk' },
    failWith: { error: null as Error | null },
  };
  (Platform as { OS: string }).OS = 'android';
  NativeModules['PatchApkInstaller'] = {
    sha256: async (uri: string) => {
      if (!(await FileSystem.getInfoAsync(uri)).exists) throw new Error(`no such file: ${uri}`);
      return sha256Hex(fake.served.bytes);
    },
    install: async (uri: string, id: string) => {
      if (fake.failWith.error) throw fake.failWith.error;
      fake.installs.push(uri);
      fake.installedAs.push(id);
    },
  };
  return fake;
}
