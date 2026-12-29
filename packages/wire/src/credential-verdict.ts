// What a server's answer says about the credential a surface carried, and what
// the surface does about it (spec/10 § Renewal). The one owner of that rule:
// the phone (apps/mobile) and web/desktop (packages/web) both read here, so a
// 4401 means the same thing on every surface.

import {
  AUTH_CLOSE_REASONS,
  CLOSE_AUTH_FAILED,
  deviceKeyProofMessage,
  renewalProofMessage,
} from './events.js';

/**
 * What the server said about a credential: took it; it has aged out and can be
 * renewed; the server failed while checking it (dial again); or refused it for
 * good. Only `refused` signs the surface out.
 */
export type CredentialVerdict =
  | { kind: 'accepted' }
  | { kind: 'expired' }
  | { kind: 'retry'; reason: string }
  | { kind: 'refused'; reason: string };

/**
 * The verdict a frame carries, or null when it carries none. `auth.revoked`
 * and `auth.expired` come ahead of the 4401 close and name the reason.
 */
export function verdictOfFrame(event: { type: string; reason?: string }): CredentialVerdict | null {
  if (event.type === 'auth.ok') return { kind: 'accepted' };
  if (event.type === 'auth.expired') return { kind: 'expired' };
  if (event.type === 'auth.revoked') return { kind: 'refused', reason: event.reason ?? '' };
  return null;
}

/**
 * The verdict a close carries, or null for a link that merely dropped. 4401 is
 * the hub turning the hello away; its reason says whether for good. The server
 * sends `auth.expired` ahead of a "credential expired" close, so a surface reads
 * the frame's verdict first and this one only when no frame came.
 */
export function verdictOfClose(code?: number, reason?: string): CredentialVerdict | null {
  if (code !== CLOSE_AUTH_FAILED) return null;
  if (reason === AUTH_CLOSE_REASONS.expired) return { kind: 'expired' };
  if (reason === AUTH_CLOSE_REASONS.error) return { kind: 'retry', reason };
  return { kind: 'refused', reason: reason && reason.length > 0 ? reason : 'invalid credential' };
}

/**
 * What an answer from `POST /api/auth/renew` means: a 403 (or a 400, a body the
 * server cannot read) is final and the surface pairs again; anything else, a
 * 404 included, is a failure tried again on the reconnect backoff.
 */
export function renewalRefused(status: number | undefined): boolean {
  return status === 403 || status === 400;
}

/** The sign-out reason when an expired credential could not be renewed. */
export const SESSION_EXPIRED = 'session expired';

/**
 * The device key a credential is bound to (`surface_pubkey`), or null when it
 * carries none. Read without checking the signature: the surface only asks
 * whether to register its own key (`POST /api/auth/device-key`), and the server
 * checks everything when it does.
 */
export function credentialDeviceKey(credential: string): string | null {
  const payload = credential.split('.')[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      surface_pubkey?: unknown;
    };
    return typeof json.surface_pubkey === 'string' ? json.surface_pubkey : null;
  } catch {
    return null;
  }
}

/**
 * Whether a surface should register its device key now: the credential is not
 * already bound to this device's key. Credentials
 * minted for an account's first device, by sign-in by
 * approval or by a desktop join carry no key, or one this device does not hold.
 */
export function needsDeviceKey(credential: string, devicePublicKey: string): boolean {
  return credentialDeviceKey(credential) !== devicePublicKey;
}

/** What a surface brings to renew its credential or bind its key: its storage, its key and its HTTP calls. */
export interface CredentialKeeper {
  loadCredential(): string | null;
  saveCredential(credential: string): void;
  /** This device's public key, base64url; made on first use. */
  devicePublicKey(): string | Promise<string>;
  /** `message` signed with this device's key, base64url; null when it has none. Throws when the key could not be read. */
  sign(message: string): string | null | Promise<string | null>;
  renew(body: {
    credential: string;
    at: number;
    signature: string;
  }): Promise<{ credential: string }>;
  registerDeviceKey(body: {
    publicKey: string;
    at: number;
    signature: string;
  }): Promise<{ credential: string }>;
  /** The HTTP status an error from `renew` carries, if it is an HTTP answer. */
  statusOf(err: unknown): number | undefined;
  now?: () => number;
}

export type RenewalOutcome =
  | { kind: 'renewed' }
  /** The server will not renew it: the surface pairs again. */
  | { kind: 'refused'; reason: string }
  /** No answer, or a server failure: try again later. */
  | { kind: 'failed'; reason: string };

/**
 * Renew the expired credential (`POST /api/auth/renew`): sign the proof with
 * the device key and keep the fresh credential. The answer to `renew` must not
 * itself wait for a renewal.
 */
export function renewCredentialWith(keeper: CredentialKeeper): Promise<RenewalOutcome> {
  // One at a time: the socket and every REST call that met the expired
  // credential wait for the same renewal.
  inFlight ??= renewOnce(keeper).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** The renewal under way, if any. */
let inFlight: Promise<RenewalOutcome> | null = null;

/**
 * Whether an HTTP answer is the server saying the credential ran out (401
 * `credential expired`): wait for `renewCredentialWith` and ask again, rather
 * than reading it as a refusal.
 */
export function isExpiredAnswer(status: number, error: string): boolean {
  return status === 401 && error === AUTH_CLOSE_REASONS.expired;
}

/** What a surface binds to its REST client so an expired answer is renewed once and the call asked again. */
export interface RenewingRequest<T> {
  /** The credential store the call reads its bearer from. */
  loadCredential(): string | null;
  /** One attempt, reading the stored credential as it starts. */
  send(): Promise<T>;
  /** Whether a thrown error is the server saying the credential ran out. */
  isExpired(error: unknown): boolean;
  renew(): Promise<RenewalOutcome>;
  /** A renewal that did not happen; the call then throws its original expired error. */
  renewalFailed?(outcome: Exclude<RenewalOutcome, { kind: 'renewed' }>): void;
}

/**
 * Send a REST call and, when the server answers that the credential ran out,
 * ask again with a fresh one. The call remembers the credential it was sent
 * with: when the stored one has since changed, another renewal already
 * finished and the call just retries with it. Only a call still holding the
 * stored credential renews it.
 */
export async function sendRenewing<T>(req: RenewingRequest<T>): Promise<T> {
  const sentWith = req.loadCredential();
  try {
    return await req.send();
  } catch (e) {
    if (!req.isExpired(e)) throw e;
    if (req.loadCredential() === sentWith) {
      const outcome = await req.renew();
      if (outcome.kind !== 'renewed') {
        req.renewalFailed?.(outcome);
        throw e;
      }
    }
    return req.send();
  }
}

async function renewOnce(keeper: CredentialKeeper): Promise<RenewalOutcome> {
  const credential = keeper.loadCredential();
  if (!credential) return { kind: 'refused', reason: 'no credential' };
  const at = Math.floor((keeper.now ?? Date.now)() / 1000);
  try {
    const signature = await keeper.sign(renewalProofMessage(credential, at));
    if (signature === null) return { kind: 'refused', reason: 'no device key' };
    const res = await keeper.renew({ credential, at, signature });
    keeper.saveCredential(res.credential);
    return { kind: 'renewed' };
  } catch (e) {
    const reason = (e as Error).message;
    return renewalRefused(keeper.statusOf(e))
      ? { kind: 'refused', reason }
      : { kind: 'failed', reason };
  }
}

/**
 * Bind the live credential to this device's key when it is not already
 * (`POST /api/auth/device-key`). Resolves whether it did; a failure throws, and
 * the next connection tries again.
 */
export async function ensureDeviceKeyWith(keeper: CredentialKeeper): Promise<boolean> {
  const credential = keeper.loadCredential();
  if (!credential) return false;
  const publicKey = await keeper.devicePublicKey();
  if (!needsDeviceKey(credential, publicKey)) return false;
  const at = Math.floor((keeper.now ?? Date.now)() / 1000);
  const signature = await keeper.sign(deviceKeyProofMessage(credential, publicKey, at));
  if (signature === null) throw new Error('this device has no key to bind');
  const res = await keeper.registerDeviceKey({ publicKey, at, signature });
  // A credential replaced meanwhile (renewed, a link adopted) is the newer one: keep it.
  if (keeper.loadCredential() === credential) keeper.saveCredential(res.credential);
  return true;
}

/**
 * Why a surface was signed out, as the title of the screen it lands on: a short
 * label, never a sentence, for each reason that can end its session — the
 * server's refusals (server ws/hello.ts, a revocation's own reason) and an
 * expired credential that could not be renewed (SESSION_EXPIRED). `device`
 * names it: "phone", "device". Null when it was never signed in, which is no
 * sign-out to explain.
 */
export function signedOutTitle(reason: string, device: string): string | null {
  switch (reason) {
    case 'this device is not linked yet':
      return null;
    case 'surface revoked':
    case 'revoked':
      return `This ${device} was removed`;
    case 'surface merged into the same device':
      return 'Replaced by a newer sign-in';
    case SESSION_EXPIRED:
      return 'Sign-in expired';
    case 'no account':
      return 'Patch was reset';
    case 'invalid credential':
      return 'Sign-in not recognised';
    default:
      return 'Signed out';
  }
}
