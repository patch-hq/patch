// Test only: releases signed the way CI signs one (scripts/sign-release.mjs), with a key
// made for the test, and the verifier that trusts that key in place of the project's.

import { createHash, generateKeyPairSync } from 'node:crypto';
import { checkReleaseFile, checkReleaseIsNewer, compareVersions, verifyRelease } from '@patch/auth';
import type { ReleaseVerifier } from './first-run-api';

const sshString = (b: Buffer | string): Buffer => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

export interface TestSigner {
  verifier: ReleaseVerifier;
  /** release.json naming `files` as `version`, and its signature, by release file name. */
  sign(version: string, files: Record<string, string | Buffer>): Promise<Record<string, Buffer>>;
}

export function testSigner(): TestSigner {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const pinned = `ssh-ed25519 ${Buffer.concat([sshString('ssh-ed25519'), sshString(raw)]).toString('base64')}`;
  return {
    verifier: {
      verifyRelease: (manifest, signature) => verifyRelease(manifest, signature, pinned),
      checkReleaseFile,
      checkReleaseIsNewer,
      compareVersions,
    },
    async sign(version, files) {
      // @ts-expect-error the signing script is plain JavaScript run by CI
      const { sshSign } = (await import('../../../scripts/sign-release.mjs')) as {
        sshSign(message: Buffer, key: typeof privateKey): string;
      };
      const manifest = Buffer.from(
        JSON.stringify({
          version,
          gitSha: 'abc1234',
          builtAt: '2026-12-22T00:00:00Z',
          files: Object.fromEntries(
            Object.entries(files).map(([name, body]) => [
              name,
              {
                bytes: Buffer.byteLength(body),
                sha256: createHash('sha256').update(body).digest('hex'),
              },
            ]),
          ),
          hosts: [],
          thirdParty: {},
        }),
      );
      return {
        'release.json': manifest,
        'release.json.sig': Buffer.from(sshSign(manifest, privateKey)),
      };
    },
  };
}
