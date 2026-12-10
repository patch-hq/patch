import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function signed(digestHex: string): { sig: string; publicKeyB64Url: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const sig = cryptoSign(null, Buffer.from(digestHex, 'hex'), privateKey).toString('base64url');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { sig, publicKeyB64Url: Buffer.from(raw).toString('base64url') };
}

/** A fetch that serves a signed, real tarball of a one-file build for `version`, as the server does. */
export function release(
  scratch: string,
  version: string,
  opts: { tamper?: boolean; target?: string } = {},
): typeof fetch {
  const target = opts.target ?? 'linux-x64';
  const name = `patch-host-${version}-${target}`;
  mkdirSync(join(scratch, 'build', name), { recursive: true });
  writeFileSync(join(scratch, 'build', name, 'install'), '#!/bin/sh\n');
  execFileSync('tar', [
    '-czf',
    join(scratch, `${name}.tar.gz`),
    '-C',
    join(scratch, 'build'),
    name,
  ]);
  const bytes = readFileSync(join(scratch, `${name}.tar.gz`));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const { sig, publicKeyB64Url } = signed(digest);
  const manifest = {
    version,
    signingPublicKey: publicKeyB64Url,
    artifacts: [
      { target, file: `${name}.tar.gz`, sha256: opts.tamper ? 'f'.repeat(64) : digest, sig },
    ],
  };
  return (async (url: string) =>
    url.endsWith('.json')
      ? new Response(JSON.stringify(manifest))
      : new Response(bytes)) as unknown as typeof fetch;
}

export const quietLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as never;
