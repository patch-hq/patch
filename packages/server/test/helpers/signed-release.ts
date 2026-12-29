// Releases signed the way CI signs one (scripts/sign-release.mjs), with keys made for the
// test: what verifies them is the public key returned here, handed to the code under test.

import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error the signing script is plain JavaScript run by CI
import { signRelease, signStable } from '../../../../scripts/sign-release.mjs';

export type ReleaseFiles = Record<string, string | Buffer>;

export interface ReleaseSigner {
  /** What `publicKey` options take so these releases verify. */
  publicKey: string;
  /**
   * `files` plus the release.json, signatures and host manifest fields signing adds:
   * a development build's, or with `stable` a promoted one's.
   */
  sign(files: ReleaseFiles, version: string, stable?: 'stable'): Promise<Record<string, Buffer>>;
}

const sshString = (b: Buffer | string) => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

/** A signer whose keys live under `root`, a folder the test owns and removes. */
export function releaseSigner(root: string): ReleaseSigner {
  const release = generateKeyPairSync('ed25519');
  const artifact = generateKeyPairSync('ed25519');
  const raw = (key: typeof release.publicKey) =>
    key.export({ format: 'der', type: 'spki' }).subarray(-32);
  const publicKey = `ssh-ed25519 ${Buffer.concat([sshString('ssh-ed25519'), sshString(raw(release.publicKey))]).toString('base64')}`;

  mkdirSync(join(root, 'release'), { recursive: true });
  writeFileSync(join(root, 'release', 'patch-release.pub'), `${publicKey}\n`);
  writeFileSync(join(root, 'release', 'third-party.json'), '{}\n');
  writeFileSync(
    join(root, 'release.key'),
    release.privateKey.export({ format: 'pem', type: 'pkcs8' }),
  );
  writeFileSync(
    join(root, 'artifact.key'),
    artifact.privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .subarray(-32)
      .toString('base64url'),
  );

  // The phone update is signed too, against the certificate the app is built with.
  const certs = join(root, 'apps', 'mobile', 'certs');
  mkdirSync(certs, { recursive: true });
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test'],
      ...['-keyout', join(root, 'update.key'), '-out', join(certs, 'certificate.pem')],
    ],
    { stdio: 'ignore' },
  );

  return {
    publicKey,
    async sign(files, version, stable) {
      const dir = mkdtempSync(join(root, 'assets-'));
      try {
        for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
        const args = {
          dir,
          version,
          gitSha: 'abc1234',
          releaseKeyPath: join(root, 'release.key'),
          artifactKeyPath: join(root, 'artifact.key'),
          updateKeyPath: join(root, 'update.key'),
          repoRoot: root,
          artifactPublicKey: raw(artifact.publicKey).toString('base64url'),
        };
        await signRelease(args);
        if (stable) signStable(args);
        return Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n))]));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

const sha = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');

/** What a build publishes for `version` before it is signed: the server release and two host builds. */
export function builtRelease(
  version: string,
  serverTarball: string | Buffer = 'SERVER',
): ReleaseFiles {
  const files: ReleaseFiles = {
    'patch-server.tar.gz': serverTarball,
    'patch-server.tar.gz.sha256': `${sha(serverTarball)}  patch-server.tar.gz\n`,
    'install.sh': '#!/bin/sh\n',
  };
  for (const target of ['linux-x64', 'linux-arm64']) {
    const file = `patch-host-${version}-${target}.tar.gz`;
    files[file] = `HOST-${target}`;
    files[`host-latest-${target}.json`] = JSON.stringify({
      version,
      gitSha: 'abc1234',
      artifacts: [{ target, file, sha256: sha(`HOST-${target}`) }],
    });
  }
  return files;
}

/** What `publishHostBuild` signs as the release's `install-host.sh`. */
export const INSTALL_SCRIPT = '#!/bin/sh\necho "the signed script ran with $PATCH_JOIN_CODE"\n';

/** Puts a signed release with a host build in `downloads`, as the release mirror leaves one. */
export async function publishHostBuild(
  downloads: string,
  signer: ReleaseSigner,
  version = '1.2.3',
  stable?: 'stable',
): Promise<void> {
  const files = { ...builtRelease(version), 'install-host.sh': INSTALL_SCRIPT };
  for (const [name, body] of Object.entries(await signer.sign(files, version, stable))) {
    writeFileSync(join(downloads, name), body);
  }
  writeFileSync(join(downloads, 'host-latest.json'), JSON.stringify({ version, artifacts: [] }));
}
