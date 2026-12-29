// CLI auth: identity loading + QR-pairing bootstrap.
//
// Identity lives at ~/.patch/identity.key (32-byte Ed25519 seed, base64url).
// The signed JWT lives at ~/.patch/credential.jwt and is presented as a
// Bearer token on REST and /ws.
//
// NO FALLBACKS — missing identity, malformed seed, expired/revoked
// credentials all surface immediately.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { generateUserKeypair, loadUserIdentity, type UserKeypair } from '@patch/auth';
import {
  configHomeDir,
  credentialFilePath,
  credentialServerPath,
  identityFilePath,
  type ResolvedConfig,
} from './config.js';

export class MissingIdentityError extends Error {
  constructor() {
    super('no identity at ' + identityFilePath() + ' — run `patch auth login` first');
    this.name = 'MissingIdentityError';
  }
}

export class CredentialMissingError extends Error {
  constructor() {
    super('no credential at ' + credentialFilePath() + ' — run `patch auth login`');
    this.name = 'CredentialMissingError';
  }
}

export class CredentialCorruptError extends Error {
  constructor(detail: string) {
    super('credential at ' + credentialFilePath() + ' is unreadable/malformed: ' + detail);
    this.name = 'CredentialCorruptError';
  }
}

export class CredentialExpiredError extends Error {
  readonly expiredAtIso: string;
  constructor(expiredAtIso: string) {
    super('credential expired at ' + expiredAtIso + ' — re-run `patch auth login`');
    this.name = 'CredentialExpiredError';
    this.expiredAtIso = expiredAtIso;
  }
}

/** The credential belongs to another server, which alone may be shown it. */
export class CredentialServerError extends Error {
  constructor(issuedBy: string, asked: string) {
    super(
      `this terminal is signed in to ${issuedBy}, not ${asked}, so its credential was not sent. ` +
        'If the address is right, run `patch auth login`',
    );
    this.name = 'CredentialServerError';
  }
}

/** A chat's command is that chat's, never the person's who signed this computer in. */
export class ChatSignInError extends Error {
  constructor() {
    super(
      "this needs a sign-in of its own, and a command started by a chat may not use the person's: it reaches Patch through this computer's host, and only the server that host is on",
    );
    this.name = 'ChatSignInError';
  }
}

export function ensureConfigDir(): void {
  const dir = configHomeDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function readIdentity(): UserKeypair {
  const path = identityFilePath();
  if (!existsSync(path)) throw new MissingIdentityError();
  const raw = readFileSync(path, 'utf8').trim();
  return loadUserIdentity(raw);
}

/**
 * Keep the credential the server at `serverUrl` issued: the token on one line and that server on the
 * next, in the one file, so that nothing but a write of the credential changes where it is sent.
 */
export function writeCredential(jwt: string, serverUrl: string): void {
  ensureConfigDir();
  const path = credentialFilePath();
  const next = `${path}.${process.pid}.tmp`;
  writeFileSync(next, `${jwt}\n${new URL(serverUrl).origin}\n`, { mode: 0o600 });
  renameSync(next, path);
  rmSync(credentialServerPath(), { force: true });
}

/** The credential kept here and its server, which one from an older CLI names in a file beside it or not at all. */
function readCredential(configured: string): { jwt: string; issuedBy: string } {
  const path = credentialFilePath();
  if (!existsSync(path)) throw new CredentialMissingError();
  const [jwt = '', issuedBy] = readFileSync(path, 'utf8').trim().split('\n');
  if (jwt === '') throw new CredentialCorruptError('empty file');
  if (issuedBy !== undefined) return { jwt, issuedBy };
  const beside = existsSync(credentialServerPath())
    ? readFileSync(credentialServerPath(), 'utf8').trim()
    : undefined;
  const server = beside ?? new URL(configured).origin;
  // An address given for one command does not say whose the credential is from then on.
  if (beside !== undefined || !process.env.PATCH_SERVER_URL) writeCredential(jwt, server);
  return { jwt, issuedBy: server };
}

/** Load identity (creating if missing) — only for the QR bootstrap flow. */
export function loadOrCreateIdentity(): UserKeypair {
  const path = identityFilePath();
  if (existsSync(path)) return readIdentity();
  ensureConfigDir();
  const fresh = generateUserKeypair();
  // Persist as a file. We persist the private seed (NOT the public key);
  // public key is re-derivable on each load.
  writeFileSync(dirname(path) === '.' ? path : path, fresh.privateKey + '\n', {
    mode: 0o600,
  });
  chmodSync(path, 0o600);
  return fresh;
}

/** This terminal's fixed identity and name, stated to the server on pairing and on every connect. */
export function cliDevice(): { deviceId: string; deviceName: string } {
  return { deviceId: loadOrCreateIdentity().publicKey, deviceName: 'patch-cli' };
}

/** The person's sign-in, for calls to `server`. NO FALLBACK — missing = throw. */
export function bearerToken(
  config: Pick<ResolvedConfig, 'inChat' | 'serverUrl'>,
  server: string = config.serverUrl,
): string {
  if (config.inChat) throw new ChatSignInError();
  const { jwt: raw, issuedBy } = readCredential(config.serverUrl);
  const asked = new URL(server).origin;
  if (issuedBy !== asked) throw new CredentialServerError(issuedBy, asked);
  // Sanity-check the JWT shape (3 dot-separated base64url segments).
  const parts = raw.split('.');
  if (parts.length !== 3) {
    throw new CredentialCorruptError('not a JWT (expected 3 dot-separated segments)');
  }
  // Parse the payload to check exp.
  let payload: Record<string, unknown>;
  try {
    const seg = parts[1];
    if (seg === undefined) throw new Error('missing payload segment');
    payload = JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch (err) {
    throw new CredentialCorruptError('payload not valid JSON: ' + (err as Error).message);
  }
  const exp = payload['exp'];
  if (typeof exp === 'number') {
    const nowSec = Math.floor(Date.now() / 1000);
    // `<=`, as jose on the server judges it: a token is dead AT its exp second.
    if (exp <= nowSec) {
      throw new CredentialExpiredError(new Date(exp * 1000).toISOString());
    }
  }
  return raw;
}
