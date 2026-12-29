// What the installer tests share: a release signed by a key made for the test, and
// the ways a test makes an installer trust that key or lose a tool.

import { createPublicKey, generateKeyPairSync, randomBytes, createPrivateKey } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { stableManifest } from '../promote.mjs';
import { signRelease, sshSign } from '../sign-release.mjs';

const KEY_LITERAL = /^RELEASE_KEY="(ssh-ed25519 [A-Za-z0-9+/=]+)"$/m;
const STABLE_KEY_LITERAL = /^STABLE_KEY="(.*)"$/m;

/** The release key an install script carries. */
export function embeddedKey(script) {
  const found = KEY_LITERAL.exec(readFileSync(script, 'utf8'));
  if (!found) throw new Error(`${script} carries no RELEASE_KEY literal`);
  return found[1];
}

/** The stable key an install script carries: empty when it has none yet. */
export const embeddedStableKey = (script) =>
  STABLE_KEY_LITERAL.exec(readFileSync(script, 'utf8'))?.[1];

const sshString = (b) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
};
const rawPublic = (key) =>
  createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);

/** Makes the signed release in `dir` a stable one, as promote.yml does, with the keys at `paths`. */
export function promote(dir, ...paths) {
  const manifest = join(dir, 'release.json');
  const body = stableManifest(readFileSync(manifest, 'utf8'));
  const signatures = paths.map((path) => sshSign(body, createPrivateKey(readFileSync(path))));
  writeFileSync(manifest, body);
  writeFileSync(`${manifest}.sig`, signatures.join(''));
}

/** A release key, a stable key and a legacy artifact key that exist only under `root`. */
export function throwawaySigner(root) {
  const repoRoot = join(root, 'repo');
  mkdirSync(join(repoRoot, 'release'), { recursive: true });
  const made = (name) => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const blob = Buffer.concat([
      sshString(Buffer.from('ssh-ed25519')),
      sshString(rawPublic(privateKey)),
    ]);
    const publicKey = `ssh-ed25519 ${blob.toString('base64')}`;
    writeFileSync(join(repoRoot, 'release', `patch-${name}.pub`), `${publicKey} throwaway\n`);
    const path = join(root, `${name}.key`);
    writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }));
    return { publicKey, path };
  };
  const { publicKey, path: releaseKeyPath } = made('release');
  const stable = made('stable');

  const seed = randomBytes(32);
  const artifactKeyPath = join(root, 'artifact.key');
  writeFileSync(artifactKeyPath, seed.toString('base64url'));
  const artifact = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });

  return {
    publicKey,
    stablePublicKey: stable.publicKey,
    /** Signs the flat release folder `dir`, pinning `thirdParty`. */
    sign: (dir, { version = '0.1.1', thirdParty = {} } = {}) => {
      writeFileSync(join(repoRoot, 'release', 'third-party.json'), JSON.stringify(thirdParty));
      return signRelease({
        dir,
        version,
        gitSha: 'abc1234',
        releaseKeyPath,
        artifactKeyPath,
        repoRoot,
        artifactPublicKey: rawPublic(artifact).toString('base64url'),
      });
    },
    /** Signs the release in `dir` again, as stable. */
    promote: (dir) => promote(dir, releaseKeyPath, stable.path),
  };
}

/** A copy of an install script under `root` that trusts these keys instead of the project's. */
export function trusting(script, root, publicKey, stablePublicKey = '') {
  const copy = join(root, basename(script));
  writeFileSync(
    copy,
    readFileSync(script, 'utf8')
      .replace(KEY_LITERAL, `RELEASE_KEY="${publicKey}"`)
      .replace(STABLE_KEY_LITERAL, `STABLE_KEY="${stablePublicKey}"`),
  );
  return copy;
}

/** A PATH under `root` holding `tools` from this machine and nothing else. */
export function pathOf(root, tools) {
  const bin = join(root, `bin-${randomBytes(4).toString('hex')}`);
  mkdirSync(bin);
  for (const tool of tools) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found.startsWith('/')) symlinkSync(found, join(bin, tool));
  }
  return bin;
}

/** What the installers call, less ssh-keygen. */
export const TOOLS_WITHOUT_SSH_KEYGEN = [
  ...[
    'sh',
    'uname',
    'id',
    'hostname',
    'mktemp',
    'rm',
    'mkdir',
    'curl',
    'awk',
    'grep',
    'sed',
    'tar',
  ],
  ...['gzip', 'find', 'head', 'wc', 'tr', 'cut', 'shasum', 'sha256sum', 'ls', 'cat'],
];
