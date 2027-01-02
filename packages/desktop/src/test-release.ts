// Test only: releases signed the way CI signs one (scripts/sign-release.mjs), with a key
// made for the test, and the verifier that trusts that key in place of the project's; and a
// stand-in for the server a release holds.

import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkReleaseFile,
  checkReleaseIsNewer,
  compareVersions,
  isStableRelease,
  verifyRelease,
  type ReleaseManifest as SignedManifest,
} from '@patch/auth';
import type { ReleaseVerifier } from './first-run-api';

const TOKEN = `process.env.PATCH_DATA_DIR + '/local-admin.token'`;

/** The source of a server that answers /api/healthz as the real one does, making its local secret as it starts. */
export const fakeServer = (gitSha: string): string => `const fs = require('node:fs');
if (!fs.existsSync(${TOKEN})) fs.writeFileSync(${TOKEN}, require('node:crypto').randomBytes(32).toString('hex'));
const answer = (req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, version: '0.1.1', gitSha: ${JSON.stringify(gitSha)} }));
};
const { createServer } = require('node:http');
const sock = process.env.PATCH_DATA_DIR + '/local.sock';
createServer(answer).listen(Number(process.env.PORT), process.env.HOST, () => {
  fs.rmSync(sock, { force: true });
  createServer(answer).listen(sock);
});
process.on('SIGTERM', () => process.exit(0));`;

/** Gives a release a `local-secret` that prints the file `fakeServer` keeps, or fails saying it could not. */
export function withLocalSecret(releaseDir: string): string {
  mkdirSync(join(releaseDir, 'server/dist/scripts'), { recursive: true });
  writeFileSync(
    join(releaseDir, 'server/dist/scripts/local-secret.js'),
    `try { process.stdout.write(require('node:fs').readFileSync(${TOKEN}, 'utf8')); }
catch (e) { process.stderr.write('patch-server local-secret: no secret\\n'); process.exit(1); }`,
  );
  return releaseDir;
}

const sshString = (b: Buffer | string): Buffer => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

export interface TestSigner {
  verifier: ReleaseVerifier;
  /** release.json naming `files` as `version`, and its signature, by release file name; `stable` as a promoted one is. */
  sign(
    version: string,
    files: Record<string, string | Buffer>,
    stable?: boolean,
  ): Promise<Record<string, Buffer>>;
}

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const blob = Buffer.concat([sshString('ssh-ed25519'), sshString(raw)]);
  return { privateKey, pinned: `ssh-ed25519 ${blob.toString('base64')}` };
}

export function testSigner(): TestSigner {
  const { privateKey, pinned } = keyPair();
  const stableKey = keyPair();
  return {
    verifier: {
      verifyRelease: (manifest, signature) => verifyRelease(manifest, signature, pinned),
      isStableRelease: (release, manifest, signature) =>
        isStableRelease(release as SignedManifest, manifest, signature, stableKey.pinned),
      checkReleaseFile,
      checkReleaseIsNewer,
      compareVersions,
    },
    async sign(version, files, stable = false) {
      // @ts-expect-error the signing script is plain JavaScript run by CI
      const { sshSign } = (await import('../../../scripts/sign-release.mjs')) as {
        sshSign(message: Buffer, key: typeof privateKey): string;
      };
      const manifest = Buffer.from(
        JSON.stringify({
          version,
          ...(stable ? { channel: 'stable' } : {}),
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
        'release.json.sig': Buffer.from(
          [privateKey, ...(stable ? [stableKey.privateKey] : [])]
            .map((key) => sshSign(manifest, key))
            .join('\n'),
        ),
      };
    },
  };
}
