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
 * The first protocol whose server renews surface credentials
 * (`POST /api/auth/renew`), registers device keys (`POST /api/auth/device-key`)
 * and states its protocol on `auth.expired`. A server below it cannot renew,
 * so a surface keeps its pairing and says the server needs updating.
 */
export const RENEWAL_PROTOCOL = 12;

/**
 * What the server said about a credential: took it; it has aged out and can be
 * renewed; it has aged out but this server is too old to renew it (the pairing
 * stays, the server needs updating); the server failed while checking it (dial
 * again); or refused it for good. Only `refused` signs the surface out.
 */
export type CredentialVerdict =
  | { kind: 'accepted' }
  | { kind: 'expired' }
  | { kind: 'server too old'; protocol: number }
  | { kind: 'retry'; reason: string }
  | { kind: 'refused'; reason: string };

/**
 * The verdict a frame carries, or null when it carries none. `auth.revoked`
 * and `auth.expired` come ahead of the 4401 close and name the reason. An
 * `auth.expired` without a protocol, or below RENEWAL_PROTOCOL, is from a
 * server that cannot renew.
 */
export function verdictOfFrame(event: {
  type: string;
  reason?: string;
  protocol?: number;
}): CredentialVerdict | null {
  if (event.type === 'auth.ok') return { kind: 'accepted' };
  if (event.type === 'auth.expired') {
    const protocol = event.protocol ?? 0;
    return protocol >= RENEWAL_PROTOCOL
      ? { kind: 'expired' }
      : { kind: 'server too old', protocol };
  }
  if (event.type === 'auth.revoked') return { kind: 'refused', reason: event.reason ?? '' };
  return null;
}

/**
 * The verdict a close carries, or null for a link that merely dropped. 4401 is
 * the hub turning the hello away; its reason says whether for good. Every
 * server sends `auth.expired` ahead of a "credential expired" close, so a
 * surface reads the frame's verdict first and this one only when no frame came.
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
 * 404 included, is a failure tried again on the reconnect backoff. A server too
 * old to renew is known before asking (`auth.expired`'s protocol), so a 404 here
 * is a fault to say, not an old server.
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
 * Whether a surface should register its device key now: the server can take it
 * and the credential is not already bound to this device's key. Credentials
 * minted for an account's first device, by a credential link, by sign-in by
 * approval or by a desktop join carry no key, or one this device does not hold.
 */
export function needsDeviceKey(
  credential: string,
  devicePublicKey: string,
  serverProtocol: number | undefined,
): boolean {
  if ((serverProtocol ?? 0) < RENEWAL_PROTOCOL) return false;
  return credentialDeviceKey(credential) !== devicePublicKey;
}

/** What a surface brings to renew its credential or bind its key: its storage, its key and its HTTP calls. */
export interface CredentialKeeper {
  loadCredential(): string | null;
  saveCredential(credential: string): void;
  /** This device's public key, base64url; made on first use. */
  devicePublicKey(): string;
  /** `message` signed with this device's key, base64url. Throws when there is no key. */
  sign(message: string): string;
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
  let signature: string;
  try {
    signature = keeper.sign(renewalProofMessage(credential, at));
  } catch (e) {
    return { kind: 'refused', reason: (e as Error).message };
  }
  try {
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
 * Bind the live credential to this device's key when it is not already, on a
 * server at `serverProtocol` that can (`POST /api/auth/device-key`). Resolves
 * whether it did; a failure throws, and the next connection tries again.
 */
export async function ensureDeviceKeyWith(
  keeper: CredentialKeeper,
  serverProtocol: number | undefined,
): Promise<boolean> {
  const credential = keeper.loadCredential();
  if (!credential) return false;
  const publicKey = keeper.devicePublicKey();
  if (!needsDeviceKey(credential, publicKey, serverProtocol)) return false;
  const at = Math.floor((keeper.now ?? Date.now)() / 1000);
  const signature = keeper.sign(deviceKeyProofMessage(credential, publicKey, at));
  const res = await keeper.registerDeviceKey({ publicKey, at, signature });
  // A credential replaced meanwhile (renewed, a link adopted) is the newer one: keep it.
  if (keeper.loadCredential() === credential) keeper.saveCredential(res.credential);
  return true;
}

/**
 * What a surface says when its credential ran out on a server too old to renew
 * it (`server too old`), under the `serverTooOld` title. `device` names it:
 * "phone", "device". The protocol numbers go to the log, not the toast.
 */
export function cannotRenewDetail(device: string): string {
  return `This server is too old to renew this ${device}'s sign-in. Update the Patch server; the ${device} stays signed in and reconnects once it has.`;
}

/**
 * Why a surface was signed out, in words, for each reason that can end its
 * session: the server's refusals (server ws/hello.ts, a revocation's own
 * reason) and an expired credential the server would not renew
 * (SESSION_EXPIRED). `device` names it: "phone", "device". Null when it was
 * never signed in, which is no sign-out to explain.
 */
export function signedOutReason(reason: string, device: string): string | null {
  switch (reason) {
    case 'this device is not linked yet':
      return null;
    case 'surface revoked':
    case 'revoked':
      return `This ${device} was removed from your linked devices.`;
    case 'surface merged into the same device':
      return `This ${device} was linked again, which replaced this sign-in.`;
    case SESSION_EXPIRED:
      return 'Its sign-in ran out and could not be renewed.';
    case 'no account':
      return 'Patch was reset on your computer.';
    case 'invalid credential':
      return 'Patch on your computer no longer recognises it.';
    default:
      return 'Patch refused its sign-in.';
  }
}
