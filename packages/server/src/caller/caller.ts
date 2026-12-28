// Who is making a request, and what that lets them do. Every credential the
// server accepts becomes one `Caller` here; `routes.ts` says which scopes each
// route needs, and nothing else decides whether a request may run.

import { randomBytes } from 'node:crypto';
import {
  CredentialExpiredError,
  isDeviceSurfaceKind,
  verifyDaemonKey,
  verifySurfaceCredential,
  type DeviceSurfaceKind,
  type SurfaceKind,
} from '@patch/auth';
import type { ReachGate } from '../reach-gate.js';
import type { Registry } from '../registry.js';

export type Scope =
  /** The account's ordinary API. */
  | 'account'
  /** Letting something new hold the account: device tokens, join codes, pairing, approving a sign-in, moving the server. */
  | 'mint'
  /** Ending another device's or host's credential. */
  | 'revoke'
  /** What needs a person in the Patch app, though the credential mints nothing: writing hooks, which run on every host. */
  | 'person'
  /** What Patch Voice may do. */
  | 'voice'
  /** Hardware's own endpoints. */
  | 'device'
  /** What a host may do: a person at its command line. */
  | 'host'
  /** What any chat's agent may do. */
  | 'agent'
  /** What acts across the account, so an agent may once `agentsControlChats` is on. */
  | 'agent:account'
  /** What an agent may do to a chat it reaches: the one the address names. */
  | 'agent:chat';

interface Held {
  scopes: readonly Scope[];
  /** Seconds since the epoch; null when the credential does not expire. */
  expiresAt: number | null;
}

interface Known extends Held {
  accountId: string;
}

interface Signed extends Known {
  surfaceId: string;
  label: string;
  issuedAt: number;
}

/** No credential, or one that does not verify. `expired` when it was a genuine surface credential past its `exp`. */
export interface PublicCaller extends Held {
  kind: 'public';
  expired: boolean;
}
export interface SurfaceCaller extends Signed {
  kind: 'surface';
  surfaceKind: Exclude<SurfaceKind, DeviceSurfaceKind>;
}
export interface DeviceCaller extends Signed {
  kind: 'device';
  surfaceKind: DeviceSurfaceKind;
}
export interface HostCaller extends Known {
  kind: 'host';
  hostId: string;
}
/** A chat's agent, calling through its host. */
export interface AgentCaller extends Known {
  kind: 'agent';
  hostId: string;
  chatId: string;
}
export type Caller = PublicCaller | SurfaceCaller | DeviceCaller | HostCaller | AgentCaller;
/** A person's app or a piece of hardware: the callers that hold a surface credential. */
export type AuthedCaller = SurfaceCaller | DeviceCaller;

/**
 * A screen is a tablet a person uses, so it has the account's API; it cannot mint, because a credential only ever mints narrower ones.
 * A terminal's credential is a file an agent on that machine can read, so it is not taken as a person.
 */
export const SURFACE_SCOPES: Record<SurfaceKind, readonly Scope[]> = {
  terminal: ['account', 'revoke'],
  web: ['account', 'mint', 'revoke', 'person'],
  desktop: ['account', 'mint', 'revoke', 'person'],
  mobile: ['account', 'mint', 'revoke', 'person'],
  'voice-app': ['voice'],
  screen: ['account', 'person'],
  'voice-device': ['device'],
  tv: ['device'],
};

/** Whether a credential of kind `holder` may do everything one of kind `other` may. */
export function kindCovers(holder: SurfaceKind, other: SurfaceKind): boolean {
  return SURFACE_SCOPES[other].every((scope) => SURFACE_SCOPES[holder].includes(scope));
}

const publicCaller = (expired = false): PublicCaller => ({
  kind: 'public',
  scopes: [],
  expiresAt: null,
  expired,
});

export const hostCaller = (accountId: string, hostId: string): HostCaller => ({
  kind: 'host',
  accountId,
  hostId,
  scopes: ['host'],
  expiresAt: null,
});

/** A chat's agent, as its host vouches: the chat counts only where the server's record puts it on that host (`reach-gate.ts`). */
export const agentCaller = (accountId: string, hostId: string, chatId: string): AgentCaller => ({
  ...hostCaller(accountId, hostId),
  kind: 'agent',
  chatId,
  scopes: ['agent', 'agent:account', 'agent:chat'],
});

const INTERNAL_SCHEME = 'Internal ';
const BEARER_SCHEME = 'Bearer ';

/** Patch Voice: a surface whose credential opens the voice routes and nothing else. */
export function isVoiceOnly(caller: Caller): boolean {
  return caller.kind === 'surface' && caller.surfaceKind === 'voice-app';
}

/** A person in the Patch app, rather than a credential an agent could be holding. */
export function isPerson(caller: Pick<Caller, 'scopes'>): boolean {
  return caller.scopes.includes('person');
}

/** A host or one of its agents: a caller with no person behind it. */
export function isHostSide(caller: Caller): caller is HostCaller | AgentCaller {
  return caller.kind === 'host' || caller.kind === 'agent';
}

/** Who a frame sent to a host on this caller's behalf is from: the surface, or the asking host. */
export function senderOf(caller: Exclude<Caller, PublicCaller>): string {
  return isHostSide(caller) ? caller.hostId : caller.surfaceId;
}

/**
 * Callers the server itself vouches for, for a request it runs in-process on
 * someone's behalf. A ticket is random, known only to this process, resolves
 * once, and is gone when the request it was made for ends.
 */
export class InternalCallers {
  private readonly tickets = new Map<string, Caller>();
  /** What an agent may reach. Set once the account's settings are open; an agent comes only from here. */
  gate: ReachGate | undefined;

  /** Runs `request` with an Authorization value that resolves to `caller`. */
  async as<T>(caller: Caller, request: (authorization: string) => Promise<T>): Promise<T> {
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(ticket, caller);
    try {
      return await request(`${INTERNAL_SCHEME}${ticket}`);
    } finally {
      this.tickets.delete(ticket);
    }
  }

  redeem(ticket: string): Caller | null {
    const caller = this.tickets.get(ticket) ?? null;
    this.tickets.delete(ticket);
    return caller;
  }
}

/** The caller behind an Authorization header: the one place a credential is verified for HTTP. */
export async function deriveCaller(
  authorization: string | undefined,
  registry: Pick<
    Registry,
    'getAccount' | 'surfaceCredentialRefusal' | 'registeredHostIds' | 'isDaemonKeySuperseded'
  >,
  internal: InternalCallers,
): Promise<Caller> {
  if (authorization?.startsWith(INTERNAL_SCHEME)) {
    return internal.redeem(authorization.slice(INTERNAL_SCHEME.length)) ?? publicCaller();
  }
  const account = registry.getAccount();
  if (!account || !authorization?.startsWith(BEARER_SCHEME)) return publicCaller();
  const credential = authorization.slice(BEARER_SCHEME.length).trim();
  const { userPublicKey } = account;
  try {
    // Hardware credentials carry no `exp` (revoking the device ends them); every other kind must.
    const claims = await verifySurfaceCredential(credential, { userPublicKey, expectAnyExp: true });
    const device = isDeviceSurfaceKind(claims.surface_kind);
    if ((claims.exp === undefined && !device) || registry.surfaceCredentialRefusal(claims)) {
      return publicCaller();
    }
    return {
      kind: device ? 'device' : 'surface',
      accountId: account.accountId,
      surfaceId: claims.surface_id,
      surfaceKind: claims.surface_kind,
      label: claims.label,
      issuedAt: claims.iat,
      scopes: SURFACE_SCOPES[claims.surface_kind],
      expiresAt: claims.exp ?? null,
    } as AuthedCaller;
  } catch (err) {
    if (err instanceof CredentialExpiredError) return publicCaller(true);
  }
  try {
    const claims = await verifyDaemonKey(credential, { userPublicKey });
    return registry.registeredHostIds().includes(claims.daemon_id) &&
      !registry.isDaemonKeySuperseded(claims.daemon_id, claims.iat)
      ? hostCaller(account.accountId, claims.daemon_id)
      : publicCaller();
  } catch {
    return publicCaller();
  }
}
