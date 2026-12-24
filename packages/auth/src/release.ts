// The one check every updater makes before it installs anything (spec/11 § Release verification).
//
// A release carries `release.json`, naming every file in it by size and sha256 with the
// version they belong to, and `release.json.sig`, the project key's signature over those
// exact bytes in OpenSSH's signature format (the install scripts check the same file with
// `ssh-keygen -Y verify`). The public key is the constant below: nothing downloaded can
// supply or replace it.

import { createHash, createPublicKey, verify } from 'node:crypto';

/** release/patch-release.pub, which the install scripts also carry; a test holds them equal. */
export const RELEASE_PUBLIC_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFPXqZj6Mp10QzST600xNrZ+BvJtkQkVKrQsgnvy68b2';

export const RELEASE_MANIFEST = 'release.json';
export const RELEASE_SIGNATURE = 'release.json.sig';
export const RELEASE_NAMESPACE = 'patch-release';

export interface ReleaseFile {
  bytes: number;
  sha256: string;
}

export interface ReleaseHost {
  target: string;
  file: string;
  /** The voice component's tarball for this target (host components.ts). */
  voice?: string;
}

export interface ReleaseManifest {
  version: string;
  gitSha: string;
  builtAt: string;
  files: Record<string, ReleaseFile>;
  hosts: ReleaseHost[];
  /** Downloads that are not the project's own, each fixed to one URL and digest. */
  thirdParty: Record<string, { url: string; sha256: string }>;
}

/** An update that must not be installed. The message is what the person is shown. */
export class ReleaseRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseRefused';
  }
}

/** Reads the length-prefixed strings SSH wire formats are made of. */
class SshReader {
  private at = 0;
  constructor(private readonly buf: Buffer) {}
  take(n: number): Buffer {
    if (this.at + n > this.buf.length) throw new Error('truncated');
    this.at += n;
    return this.buf.subarray(this.at - n, this.at);
  }
  string(): Buffer {
    return this.take(this.take(4).readUInt32BE(0));
  }
}

const sshString = (b: Buffer | string): Buffer => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

function ed25519Key(sshPublicKey: string) {
  const blob = new SshReader(Buffer.from(sshPublicKey.split(/\s+/)[1] ?? '', 'base64'));
  if (blob.string().toString() !== 'ssh-ed25519') throw new Error('not an ssh-ed25519 key');
  const raw = blob.string();
  if (raw.length !== 32) throw new Error('not a 32-byte Ed25519 key');
  // SPKI prefix for Ed25519 (RFC 8410): node:crypto has no raw-key import.
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
  return createPublicKey({ key: spki, format: 'der', type: 'spki' });
}

/** True when `signature` (an armored SSHSIG) is `publicKey`'s signature over `message`. */
function sshSignatureVerifies(message: Uint8Array, signature: string, publicKey: string): boolean {
  try {
    const armor = /-----BEGIN SSH SIGNATURE-----([\s\S]+?)-----END SSH SIGNATURE-----/.exec(
      signature,
    );
    if (!armor) return false;
    const r = new SshReader(Buffer.from(armor[1]!.replace(/\s+/g, ''), 'base64'));
    if (r.take(6).toString() !== 'SSHSIG' || r.take(4).readUInt32BE(0) !== 1) return false;
    r.string(); // the signer's own copy of its key: never trusted, the pinned key is used
    const namespace = r.string();
    const reserved = r.string();
    const hashAlg = r.string().toString();
    const sig = new SshReader(r.string());
    if (namespace.toString() !== RELEASE_NAMESPACE) return false;
    if (hashAlg !== 'sha512' && hashAlg !== 'sha256') return false;
    if (sig.string().toString() !== 'ssh-ed25519') return false;
    const signed = Buffer.concat([
      Buffer.from('SSHSIG'),
      sshString(namespace),
      sshString(reserved),
      sshString(hashAlg),
      sshString(createHash(hashAlg).update(message).digest()),
    ]);
    return verify(null, signed, ed25519Key(publicKey), sig.string());
  } catch {
    return false;
  }
}

/**
 * The manifest in `manifest`, once its signature has verified against the project key.
 * Throws ReleaseRefused otherwise; there is no other way to obtain a ReleaseManifest.
 */
export function verifyRelease(
  manifest: Uint8Array,
  signature: string,
  publicKey: string = RELEASE_PUBLIC_KEY,
): ReleaseManifest {
  if (!sshSignatureVerifies(manifest, signature, publicKey)) {
    throw new ReleaseRefused(
      `${RELEASE_MANIFEST} is not signed by the Patch release key: refusing this release`,
    );
  }
  const m = JSON.parse(Buffer.from(manifest).toString('utf8')) as ReleaseManifest;
  if (parseVersion(m.version) === null || typeof m.files !== 'object' || !Array.isArray(m.hosts)) {
    throw new ReleaseRefused(`${RELEASE_MANIFEST} is signed but not in a form this build reads`);
  }
  return m;
}

/** The one comparison of a download's digest with the digest this project signed for it. */
function checkDigest(what: string, want: string, got: string, source: string): void {
  if (want !== got) {
    throw new ReleaseRefused(
      `${what} does not match ${source} (sha256 ${got}, signed ${want}): refusing it`,
    );
  }
}

/** Refuse `name` unless its bytes hash to what the signed manifest says. */
export function checkReleaseFile(manifest: ReleaseManifest, name: string, sha256Hex: string): void {
  const want = Object.hasOwn(manifest.files, name) ? manifest.files[name] : undefined;
  if (!want) {
    throw new ReleaseRefused(`release ${manifest.version} does not include ${name}: refusing it`);
  }
  checkDigest(name, want.sha256, sha256Hex, `release ${manifest.version}`);
}

/** Refuse a third-party download unless its bytes are the ones this build pins (pins.json). */
export function checkPinned(pin: { url: string; sha256: string }, sha256Hex: string): void {
  checkDigest(pin.url, pin.sha256, sha256Hex, 'the pin in this build');
}

/**
 * Refuse a release that is not newer than what is running: an older release still carries a
 * valid signature, so the signed version is what stops it being served again.
 */
export function checkReleaseIsNewer(manifest: ReleaseManifest, running: string): void {
  const cmp = compareVersions(manifest.version, running);
  if (cmp === null) {
    throw new ReleaseRefused(
      `cannot compare release ${manifest.version} with the running ${running}: refusing it`,
    );
  }
  if (cmp <= 0) {
    throw new ReleaseRefused(
      `release ${manifest.version} is not newer than the running ${running}: refusing it`,
    );
  }
}

/** `<major>.<minor>.<patch>` as numbers. Development builds and stable releases share the form. */
function parseVersion(v: unknown): [number, number, number] | null {
  const m = typeof v === 'string' ? /^(\d+)\.(\d+)\.(\d+)$/.exec(v) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative, zero or positive as `a` is older than, the same as or newer than `b`; null when either is not a version. */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}
