// Releases signed the way CI signs one (scripts/sign-release.mjs), with keys made for the
// test: what verifies them is the public key returned here, handed to the code under test.

import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error the scripts are plain JavaScript run by CI
import { promote } from '../../../../scripts/lib/release-fixture.mjs';
// @ts-expect-error the signing script is plain JavaScript run by CI
import { signRelease, sshSign } from '../../../../scripts/sign-release.mjs';
// @ts-expect-error the signing script is plain JavaScript run by CI
import { signVoiceRelease } from '../../../../scripts/sign-voice-release.mjs';
// @ts-expect-error plain JavaScript run by CI
import { handOver } from '../../../../scripts/lib/voice-fixture.mjs';
// @ts-expect-error plain JavaScript run by CI
import { checkSigned, manifestToSign } from '../../../../scripts/promote-voice.mjs';

export type ReleaseFiles = Record<string, string | Buffer>;

export interface ReleaseSigner {
  /** What `publicKey` options take so these releases verify. */
  publicKey: string;
  /** The key promoted releases carry a signature of too. */
  stablePublicKey: string;
  /**
   * `files` plus the release.json, signatures and host manifest fields signing adds:
   * a development build's, or with `stable` a promoted one's.
   */
  sign(files: ReleaseFiles, version: string, stable?: 'stable'): Promise<Record<string, Buffer>>;
  /**
   * A release of Patch Voice as its signing job writes it: the APK, sidecar and bundle a Voice
   * build hands over, signed, tagged `dev-<version>` (or `v-` when `stable`). `over` changes what
   * the build handed over, so a test can publish what the signing job would refuse.
   */
  signVoice(version: string, over?: VoiceBuild): Promise<Record<string, Buffer>>;
}

export interface VoiceBuild {
  stable?: 'stable';
  runtime?: string;
  /** Replaces the sidecar's fields. */
  sidecar?: Record<string, unknown>;
  /** Replaces the bundle envelope's fields. */
  update?: Record<string, unknown>;
  apk?: string;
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
  const stable = generateKeyPairSync('ed25519');
  const artifact = generateKeyPairSync('ed25519');
  const raw = (key: typeof release.publicKey) =>
    key.export({ format: 'der', type: 'spki' }).subarray(-32);
  const ssh = (key: typeof release.publicKey) =>
    `ssh-ed25519 ${Buffer.concat([sshString('ssh-ed25519'), sshString(raw(key))]).toString('base64')}`;

  mkdirSync(join(root, 'release'), { recursive: true });
  writeFileSync(join(root, 'release', 'third-party.json'), '{}\n');
  for (const [name, pair] of Object.entries({ release, stable })) {
    writeFileSync(join(root, 'release', `patch-${name}.pub`), `${ssh(pair.publicKey)}\n`);
    writeFileSync(
      join(root, `${name}.key`),
      pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    );
  }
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
    publicKey: ssh(release.publicKey),
    stablePublicKey: ssh(stable.publicKey),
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
        if (stable) promote(dir, args.releaseKeyPath, join(root, 'stable.key'));
        return Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n))]));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    async signVoice(version, over = {}) {
      const dir = mkdtempSync(join(root, 'voice-'));
      try {
        // As Patch Voice's workflow hands it over, signed as sign-voice.yml signs it, and with `stable`
        // promoted as promote-voice.yml promotes it: the checked manifest, signed by both keys.
        handOver(dir, {
          version,
          repo: 'o/voice',
          runtime: over.runtime,
          apk: over.apk,
          sidecar: over.sidecar,
          update: over.update,
        });
        await signVoiceRelease({
          dir,
          version,
          tag: `dev-${version}`,
          gitSha: 'abc1234',
          releaseKeyPath: join(root, 'release.key'),
          updateKeyPath: join(root, 'update.key'),
          repoRoot: root,
          repo: 'o/voice',
        });
        if (over.stable) {
          const body = manifestToSign({ dir, version, repoRoot: root, repo: 'o/voice' });
          writeFileSync(join(dir, 'voice-release.json'), body);
          writeFileSync(
            join(dir, 'voice-release.json.sig'),
            ['release', 'stable']
              .map((k) =>
                sshSign(Buffer.from(body), createPrivateKey(readFileSync(join(root, `${k}.key`)))),
              )
              .join(''),
          );
          checkSigned({ dir, version, repoRoot: root, repo: 'o/voice' });
        }
        return Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n))]));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

const sha = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');

/** The release's `install-host.sh`. */
export const INSTALL_SCRIPT = '#!/bin/sh\necho "the signed script ran with $PATCH_JOIN_CODE"\n';

/** What a build publishes for `version` before it is signed: the server release and two host builds. */
export function builtRelease(
  version: string,
  serverTarball: string | Buffer = 'SERVER',
): ReleaseFiles {
  const files: ReleaseFiles = {
    'patch-server.tar.gz': serverTarball,
    'patch-server.tar.gz.sha256': `${sha(serverTarball)}  patch-server.tar.gz\n`,
    'install.sh': '#!/bin/sh\n',
    'install-host.sh': INSTALL_SCRIPT,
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

/** Puts a signed release with a host build in `downloads`, as the release mirror leaves one. */
export async function publishHostBuild(
  downloads: string,
  signer: ReleaseSigner,
  version = '1.2.3',
  stable?: 'stable',
): Promise<void> {
  const files = await signer.sign(builtRelease(version), version, stable);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(downloads, name), body);
  }
  writeFileSync(join(downloads, 'host-latest.json'), JSON.stringify({ version, artifacts: [] }));
}
