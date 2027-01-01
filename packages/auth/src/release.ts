// The one check every updater makes before it installs anything (spec/11 § Release verification).
//
// A release carries `release.json`, naming every file in it by size and sha256 with the
// version they belong to, and `release.json.sig`, the project key's signature over those
// exact bytes in OpenSSH's signature format (the install scripts check the same file with
// `ssh-keygen -Y verify`). The public key is the constant below: nothing downloaded can
// supply or replace it.
//
// The phone loads this file too (`@patch/auth/release`), and has neither node:crypto nor Buffer.

import * as ed from '@noble/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';

ed.etc.sha512Sync = (...m: Uint8Array[]): Uint8Array => sha512(ed.etc.concatBytes(...m));

/** release/patch-release.pub, which the install scripts also carry; a test holds them equal. */
export const RELEASE_PUBLIC_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFPXqZj6Mp10QzST600xNrZ+BvJtkQkVKrQsgnvy68b2';

/**
 * The key a stable release is signed with as well, held only where stable releases are made
 * (release/patch-stable.pub, deploy.md § The stable key).
 */
export const STABLE_PUBLIC_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII3xSawXZnYniQ4gZ4tvbN3zo/pLh8aWtVK2EGuU0Sg9';

export const RELEASE_MANIFEST = 'release.json';
export const RELEASE_SIGNATURE = 'release.json.sig';
export const RELEASE_NAMESPACE = 'patch-release';

/** The signed manifest and signature of Patch Voice's own releases (spec/11 § Mobile updates). */
export const VOICE_RELEASE_MANIFEST = 'voice-release.json';
export const VOICE_RELEASE_SIGNATURE = 'voice-release.json.sig';
/** What `app` says in them. */
export const VOICE_RELEASE_APP = 'patch-voice';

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
  /** Signed when a build is promoted (scripts/sign-release.mjs `--stable`); a development build has none. */
  channel?: 'stable';
  gitSha: string;
  builtAt: string;
  /**
   * Which app this release is, when it is not Patch: one signed with the same key and shaped the
   * same, so a release of one app can never be taken for the other's. Patch's own has none.
   */
  app?: string;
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

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const uint32 = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
};

/** Reads the length-prefixed strings SSH wire formats are made of. */
class SshReader {
  private at = 0;
  constructor(private readonly buf: Uint8Array) {}
  take(n: number): Uint8Array {
    if (this.at + n > this.buf.length) throw new Error('truncated');
    this.at += n;
    return this.buf.subarray(this.at - n, this.at);
  }
  uint32(): number {
    const b = this.take(4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0);
  }
  string(): Uint8Array {
    return this.take(this.uint32());
  }
}

const sshString = (body: Uint8Array): Uint8Array => concatBytes(uint32(body.length), body);

function ed25519Key(sshPublicKey: string): Uint8Array {
  const blob = new SshReader(bytesOf(sshPublicKey.split(/\s+/)[1] ?? ''));
  if (textOf(blob.string()) !== 'ssh-ed25519') throw new Error('not an ssh-ed25519 key');
  const raw = blob.string();
  if (raw.length !== 32) throw new Error('not a 32-byte Ed25519 key');
  return raw;
}

/** True when one of the armored SSHSIGs in `signatures` is `publicKey`'s over `message`. */
function sshSignatureVerifies(message: Uint8Array, signatures: string, publicKey: string): boolean {
  const armored = signatures.matchAll(
    /-----BEGIN SSH SIGNATURE-----([\s\S]+?)-----END SSH SIGNATURE-----/g,
  );
  return [...armored].some(([, body]) => oneSignatureVerifies(message, body!, publicKey));
}

function oneSignatureVerifies(message: Uint8Array, body: string, publicKey: string): boolean {
  try {
    const r = new SshReader(bytesOf(body.replace(/\s+/g, '')));
    if (textOf(r.take(6)) !== 'SSHSIG' || r.uint32() !== 1) return false;
    r.string(); // the signer's own copy of its key: never trusted, the pinned key is used
    const namespace = r.string();
    const reserved = r.string();
    const hashAlg = r.string();
    const sig = new SshReader(r.string());
    if (textOf(namespace) !== RELEASE_NAMESPACE) return false;
    const hash = { sha256, sha512 }[textOf(hashAlg)];
    if (!hash) return false;
    if (textOf(sig.string()) !== 'ssh-ed25519') return false;
    const signed = concatBytes(
      utf8ToBytes('SSHSIG'),
      sshString(namespace),
      sshString(reserved),
      sshString(hashAlg),
      sshString(hash(message)),
    );
    // zip215 off: the strict RFC 8032 check.
    return ed.verify(sig.string(), signed, ed25519Key(publicKey), { zip215: false });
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
  /** The app it must be a release of; absent for Patch's own, which must say none. */
  app?: string,
): ReleaseManifest {
  const name = app === undefined ? RELEASE_MANIFEST : VOICE_RELEASE_MANIFEST;
  if (!sshSignatureVerifies(manifest, signature, publicKey)) {
    throw new ReleaseRefused(
      `${name} is not signed by the Patch release key: refusing this release`,
    );
  }
  const m = JSON.parse(textOf(manifest)) as ReleaseManifest;
  if (parseVersion(m.version) === null || typeof m.files !== 'object' || !Array.isArray(m.hosts)) {
    throw new ReleaseRefused(`${name} is signed but not in a form this build reads`);
  }
  // Both are signed with one key, so what the signature covers is not enough to tell them apart.
  if (m.app !== app) {
    throw new ReleaseRefused(
      `${name} is a release of ${m.app ?? 'Patch'}, not of ${app ?? 'Patch'}: refusing it`,
    );
  }
  return m;
}

/** A release of Patch Voice, signed with the project key (`voice-release.json`). */
export function verifyVoiceRelease(
  manifest: Uint8Array,
  signature: string,
  publicKey: string = RELEASE_PUBLIC_KEY,
): ReleaseManifest {
  return verifyRelease(manifest, signature, publicKey, VOICE_RELEASE_APP);
}

/**
 * Whether a verified release is a stable one: its manifest says so, and the stable key signed
 * it too. The release key alone signs every development build.
 */
export function isStableRelease(
  release: ReleaseManifest,
  manifest: Uint8Array,
  signature: string,
  stableKey: string = STABLE_PUBLIC_KEY,
): boolean {
  return release.channel === 'stable' && sshSignatureVerifies(manifest, signature, stableKey);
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
export function checkReleaseIsNewer(
  manifest: Pick<ReleaseManifest, 'version'>,
  running: string,
): void {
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
