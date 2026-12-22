import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error the signing script is plain JavaScript run by CI
import { sshSign } from '../../../../scripts/sign-release.mjs';

/** A throwaway release key, with its public half as `release/patch-release.pub` writes one. */
export function releaseKey(): { privateKey: KeyObject; publicKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const field = (b: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length);
    return Buffer.concat([len, b]);
  };
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const blob = Buffer.concat([field(Buffer.from('ssh-ed25519')), field(raw)]);
  return { privateKey, publicKey: `ssh-ed25519 ${blob.toString('base64')}` };
}

/** The key every updater under test is told to trust in place of the project's. */
export const TEST_KEY = releaseKey();

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** `release.json` and `release.json.sig` for `manifest`, signed as CI's sign job signs them. */
export function signedRelease(
  manifest: Record<string, unknown>,
  privateKey: KeyObject = TEST_KEY.privateKey,
): Record<string, Buffer> {
  const body = Buffer.from(
    JSON.stringify({ gitSha: 'abc1234', builtAt: 'now', thirdParty: {}, ...manifest }),
  );
  return {
    'release.json': body,
    'release.json.sig': Buffer.from(sshSign(body, privateKey) as string),
  };
}

/** A fetch that answers `/api/host/<name>` from `files` and 404s the rest, noting each name asked for. */
export function serving(files: Record<string, Buffer>, asked: string[] = []): typeof fetch {
  return (async (url: string) => {
    const name = url.slice(url.lastIndexOf('/') + 1);
    asked.push(name);
    const bytes = Object.hasOwn(files, name) ? files[name] : undefined;
    return bytes ? new Response(bytes) : new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

export type Tamper =
  /** The tarball served is not the one the signed manifest names. */
  | 'tarball'
  /** release.json was changed after it was signed. */
  | 'manifest'
  /** The release is signed, by a key that is not the one trusted. */
  | 'other-key'
  /** The signed manifest lists this host's build but gives no digest for it. */
  | 'unnamed';

/** The files of a signed release holding a real tarball of a one-file build for `version`. */
export function releaseFiles(
  scratch: string,
  version: string,
  opts: { tamper?: Tamper; target?: string } = {},
): Record<string, Buffer> {
  const target = opts.target ?? 'linux-x64';
  const name = `patch-host-${version}-${target}`;
  const file = `${name}.tar.gz`;
  mkdirSync(join(scratch, 'build', name), { recursive: true });
  writeFileSync(join(scratch, 'build', name, 'install'), '#!/bin/sh\n');
  execFileSync('tar', ['-czf', join(scratch, file), '-C', join(scratch, 'build'), name]);
  const bytes = readFileSync(join(scratch, file));
  const signed = signedRelease(
    {
      version,
      files:
        opts.tamper === 'unnamed' ? {} : { [file]: { bytes: bytes.length, sha256: sha256(bytes) } },
      hosts: [{ target, file }],
    },
    opts.tamper === 'other-key' ? releaseKey().privateKey : undefined,
  );
  return {
    ...signed,
    ...(opts.tamper === 'manifest'
      ? {
          'release.json': Buffer.from(signed['release.json']!.toString().replace(version, '9.9.9')),
        }
      : {}),
    [file]: opts.tamper === 'tarball' ? Buffer.concat([bytes, Buffer.from('x')]) : bytes,
  };
}

/** A fetch that serves `releaseFiles`, as the server does. */
export const release = (
  scratch: string,
  version: string,
  opts: { tamper?: Tamper; target?: string } = {},
): typeof fetch => serving(releaseFiles(scratch, version, opts));

export const quietLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as never;
