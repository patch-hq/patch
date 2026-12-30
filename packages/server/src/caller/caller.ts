// Who is making a request, and what that lets them do. Every credential the
// server accepts becomes one `Caller` here; `routes.ts` says which scopes each
// route needs, and nothing else decides whether a request may run.

import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import {
  CredentialExpiredError,
  isDeviceSurfaceKind,
  verifyDaemonKey,
  verifySurfaceCredential,
  type DeviceSurfaceKind,
  type SurfaceKind,
} from '@patch/auth';
import type { CheckGuard } from '../check/guard.js';
import { isLocalSurfaceId } from '../local-admin.js';
import type { Asker } from '../permissions/permit.js';
import type { Registry } from '../registry.js';
import { requestUnproved, type ProofRegistry } from './device-proof.js';
import { FRAMES, type SurfaceFrameType } from './frames.js';
import type { AgentRoute } from './routes.js';

export const SCOPES = [
  /** The account's ordinary API. */
  'account',
  /** Letting something new hold the account: device tokens, join codes, pairing, approving a sign-in, moving the server. */
  'mint',
  /** Ending another device's or host's credential. */
  'revoke',
  /** What needs a person in the Patch app, though the credential mints nothing: writing hooks, which run on every host. */
  'person',
  /** What Patch Voice may do. */
  'voice',
  /** What the display page does on a tablet or browser made a screen: show chats, call, dictate, run timers. */
  'screen',
  /** The timers, for a TV's display page. */
  'device',
  /** What a host may do. */
  'host',
] as const;
export type Scope = (typeof SCOPES)[number];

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
  /** Its device is known to prove its key, and this call does not (`device-proof.ts`). */
  unproved?: boolean;
}

/** No credential, or one that does not verify. `expired` when it was a genuine surface credential past its `exp`. */
export interface PublicCaller extends Held {
  kind: 'public';
  expired: boolean;
}
export interface SurfaceCaller extends Signed {
  kind: 'surface';
  surfaceKind: Exclude<SurfaceKind, DeviceSurfaceKind> | 'screen';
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
export interface AgentCaller extends Known, Asker {
  kind: 'agent';
}
/**
 * A chat's agent for the one request it has been allowed (`permissions/`), with the scopes of whoever approved it.
 * It is no surface: it has no record, push token or socket, and is never taken for the app that approved it.
 */
export interface AllowedAgentCaller extends Known {
  kind: 'allowed-agent';
  hostId: string;
  chatId: string;
}
/** Whoever showed a credential. */
export type KnownCaller = AuthedCaller | HostCaller | AgentCaller;
export type Caller = PublicCaller | KnownCaller;
/** The callers that hold a surface credential: a person's app or a piece of hardware. */
export type SignedCaller = SurfaceCaller | DeviceCaller;
/** Who a route open to surfaces is called by: one of them, or an agent allowed to. */
export type AuthedCaller = SignedCaller | AllowedAgentCaller;

/**
 * A screen is a tablet anyone in the house may touch, so it has what its page does and nothing else of the account.
 * A terminal's credential is a file an agent on that machine can read, so it is not taken as a person.
 */
export const SURFACE_SCOPES: Record<SurfaceKind, readonly Scope[]> = {
  terminal: ['account', 'revoke'],
  web: ['account', 'mint', 'revoke', 'person'],
  desktop: ['account', 'mint', 'revoke', 'person'],
  mobile: ['account', 'mint', 'revoke', 'person'],
  'voice-app': ['voice'],
  screen: ['screen'],
  // It has only its control socket, which checks its token itself.
  'voice-device': [],
  tv: ['device'],
};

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

/** A chat's agent, as its host vouches: the chat counts only where the server's record puts it on that host (`permissions/`). */
export const agentCaller = (accountId: string, asker: Asker): AgentCaller => ({
  ...hostCaller(accountId, asker.hostId),
  ...asker,
  kind: 'agent',
});

/** A surface as a row of the registry, a connection or a caller. */
interface Surface {
  surfaceKind: SurfaceKind;
  surfaceId: string;
  /** This connection or call has not shown the device key its app is known to prove (`device-proof.ts`). */
  unproved?: boolean;
}

/**
 * What a surface may do. A local credential is a file, like a terminal's, and one shown without the
 * key it goes with may be a copy: either may do what a terminal may, whatever its kind. A copy of
 * a screen's or a TV's may do nothing.
 */
const scopesOf = (s: Surface): readonly Scope[] => {
  if (s.unproved && isDeviceSurfaceKind(s.surfaceKind)) return [];
  return SURFACE_SCOPES[isLocalSurfaceId(s.surfaceId) || s.unproved ? 'terminal' : s.surfaceKind];
};

/** Whether a surface may put this frame on the account socket. */
export const mayPut = (s: Surface, frame: SurfaceFrameType): boolean => {
  const needed: readonly Scope[] = FRAMES[frame];
  return needed.some((scope) => scopesOf(s).includes(scope));
};

/** Whether words from this surface go to a chat as the owner's: a screen's do only where the owner trusts whoever speaks to it. */
export const speaksForOwner = (s: Surface, trustedDevices: readonly string[]): boolean =>
  s.surfaceKind !== 'screen' || trustedDevices.includes(s.surfaceId);

/** Whether this surface is an app with a person at it. */
export const isPersonsApp = (s: Surface): boolean => scopesOf(s).includes('person');

/** Whether a person asked for this themselves, rather than allowing an agent to. */
export const isPerson = (caller: AuthedCaller): boolean =>
  caller.kind !== 'allowed-agent' && isPersonsApp(caller);

/** The app a person drives with this surface id, while it is signed in: who an approval counts from. */
export function personsApp(
  registry: Pick<Registry, 'getAccount' | 'getSurface'>,
  surfaceId: string,
): SurfaceCaller | undefined {
  const account = registry.getAccount();
  const surface = registry.getSurface(surfaceId);
  if (!account || !surface || surface.revoked === true || !isPersonsApp(surface)) return undefined;
  return {
    kind: 'surface',
    accountId: account.accountId,
    surfaceId,
    surfaceKind: surface.surfaceKind as SurfaceCaller['surfaceKind'],
    label: surface.label,
    issuedAt: surface.issuedAt,
    scopes: scopesOf(surface),
    expiresAt: null,
  };
}

/**
 * An agent's request once allowed. It holds the scopes of the person who approved it, or, where nobody had to be
 * asked, the account's: the verdict let it in.
 */
export const allowedAgent = (
  { accountId, hostId, chatId }: AgentCaller,
  approver?: SurfaceCaller,
): AllowedAgentCaller => ({
  kind: 'allowed-agent',
  accountId,
  hostId,
  chatId,
  scopes: approver?.scopes ?? SURFACE_SCOPES.terminal,
  expiresAt: null,
});

const INTERNAL_SCHEME = 'Internal ';
const BEARER_SCHEME = 'Bearer ';

/** Patch Voice: a surface whose credential opens the voice routes and nothing else. */
export function isVoiceOnly(caller: Caller): boolean {
  return caller.kind === 'surface' && caller.surfaceKind === 'voice-app';
}

/** A host or one of its agents: a caller with no person behind it. */
export function isHostSide(caller: Caller): caller is HostCaller | AgentCaller {
  return caller.kind === 'host' || caller.kind === 'agent';
}

/** Whether a chat's agent asked for this, one a person allowed included. */
export const isAgents = (caller: Caller): boolean =>
  caller.kind === 'agent' || caller.kind === 'allowed-agent';

/** Marks a message an agent sent for the person as an automatic one; nothing on a person's own. */
export const sentBy = (caller: Caller): { origin?: 'machine' } =>
  isAgents(caller) ? { origin: 'machine' } : {};

/**
 * Whether a caller let in as its request began still is. It may have been put off the account since: while its
 * body came in, or while a person decided what its agent asked.
 */
export const stillIn = (
  caller: KnownCaller,
  registry: Pick<Registry, 'isHostRevoked' | 'surfaceCredentialRefusal'>,
): boolean =>
  'hostId' in caller
    ? !registry.isHostRevoked(caller.hostId)
    : registry.surfaceCredentialRefusal({
        surface_id: caller.surfaceId,
        iat: caller.issuedAt,
      }) === null;

/** Who a frame sent to a host on this caller's behalf is from: the surface, or the asking host. */
export function senderOf(caller: KnownCaller): string {
  return 'hostId' in caller ? caller.hostId : caller.surfaceId;
}

/**
 * Callers the server itself vouches for, for a request it runs in-process on
 * someone's behalf. A ticket is random, known only to this process, resolves
 * once, and is gone when the request it was made for ends.
 */
export class InternalCallers {
  /** Decides what an agent asks for (`permissions/agent-requests.ts`). Only this class makes an agent's caller, so it is set here. */
  judge?: AgentJudge;
  /** Holds a person's app to its device's check on the routes marked for it (`check/guard.ts`). */
  check?: CheckGuard;
  private readonly tickets = new Map<string, Caller>();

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

/** Why a request goes no further, as its answer. */
export interface Refused {
  status: number;
  refusal: object;
}

/** Lets an agent's request on, as the caller it runs as and with the query and body it runs on, or says why not. */
export type AgentJudge = (
  req: FastifyRequest,
  agent: AgentCaller,
  route: AgentRoute,
) => Promise<{ caller: Caller; query?: unknown; body?: unknown } | Refused>;

/** The caller behind an Authorization header: the one place a credential is verified for HTTP. */
export async function deriveCaller(
  authorization: string | undefined,
  registry: Pick<
    Registry,
    | 'getAccount'
    | 'surfaceCredentialRefusal'
    | 'surfaceKindOf'
    | 'registeredHostIds'
    | 'isDaemonKeySuperseded'
  > &
    ProofRegistry,
  internal: InternalCallers,
  /** What the call carries to show it is from the device that signed in. */
  proof?: string,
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
    const signed = await verifySurfaceCredential(credential, { userPublicKey, expectAnyExp: true });
    const claims = { ...signed, surface_kind: registry.surfaceKindOf(signed) };
    const device = isDeviceSurfaceKind(claims.surface_kind);
    if ((claims.exp === undefined && !device) || registry.surfaceCredentialRefusal(claims)) {
      return publicCaller();
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const surface: Surface = {
      surfaceId: claims.surface_id,
      surfaceKind: claims.surface_kind,
      ...(requestUnproved(registry, claims, credential, proof, nowSec) ? { unproved: true } : {}),
    };
    return {
      ...surface,
      kind: device ? 'device' : 'surface',
      accountId: account.accountId,
      label: claims.label,
      issuedAt: claims.iat,
      scopes: scopesOf(surface),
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
