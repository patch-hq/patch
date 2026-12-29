// Auth + presence REST endpoints.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { ulid } from 'ulid';
import {
  completePairing,
  createPairingNonce,
  generateUserKeypair,
  mintSurfaceCredential,
  mintDaemonKey,
  verifyHostRegistration,
  renewSurfaceCredential,
  bindDeviceKey,
  InMemoryPairingNonceStore,
  CredentialBindingError,
  isDeviceSurfaceKind,
  CredentialVerificationError,
  CredentialMissingExpError,
  CredentialFutureIatError,
  PairingKindRefusedError,
  PairingNonceExpiredError,
  PairingNonceUnknownError,
  type PairingNonceStore,
  type SurfaceKind,
} from '@patch/auth';
import { AccountConflictError, type Registry } from './registry.js';
import { publicJoinCommand, relayJoinCommand, type ReleaseInstaller } from './host-join-command.js';
import { presenceForReaders, type PresenceTracker } from './presence.js';
import type { SpeechEngineStore } from './speech-engines.js';
import {
  encodePairingUri,
  formatShortCode,
  MIN_HOST_PROTOCOL,
  SharedSettingsPatch,
  type PairingRelay,
  type WireEvent,
} from '@patch/wire';
import { openTypedCode, sealTypedCode } from '@patch/auth/typed-code';
import { PAIR_SLOT_RE } from '@patch/relay';
import { join } from 'node:path';
import { askerName, SignInRequestStore, TooManySignInRequestsError } from './signin-requests.js';
import type { DeviceNetworks } from './device-networks.js';
import { signInPrompt, type SignInContext } from '@patch/wire';
import { ShortCodeStore } from './short-codes.js';
import { PairSlotFullError } from '@patch/relay';
import { callerKey, PAIR_CODE_REQUESTS_PER_MINUTE, signedIn } from './edge/index.js';
import { administratorVouches, type AdministratorsFolder } from './administrator.js';
import type { LeftByRecovery } from './left-by-recovery.js';
import { localSurfaceId } from './local-admin.js';
import { DEFAULT_SETTINGS } from './settings.js';
import { SettingsError, type SharedSettingsService } from './shared-settings/index.js';
import { replyForbidden } from './caller/authority.js';
import { isAgents, isPerson, isPersonsApp, senderOf, type AuthedCaller } from './caller/caller.js';
import { proofOf, requestUnproved } from './caller/device-proof.js';
import { keysHeld, settingsReadBy, settingsSentTo } from './caller/sent.js';
import { authed, called, surfaceAuthed } from './http/authed.js';

/** Validate that `s` decodes from base64url to exactly 32 bytes (Ed25519 pub key). */
function isValidEd25519PublicKey(s: string): boolean {
  if (typeof s !== 'string' || s.length === 0 || s.length > 100) return false;
  // base64url alphabet: A-Z a-z 0-9 - _ (no padding)
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return false;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(s, 'base64url');
    // Node's Buffer.from(s, 'base64url') never throws regardless of input —
    // it decodes leniently. The catch is defensive-only and unreachable.
    /* v8 ignore next 3 */
  } catch {
    return false;
  }
  return bytes.length === 32;
}

/**
 * True iff `e` is a *known bad-input* error from the pairing/credential path
 * (tampered/expired/unknown nonce, mismatched binding, malformed credential).
 * Used to map only these to a 400 — every other error rethrows so misconfig or
 * internal bugs surface as a real 500 rather than being masked as "bad request"
 * (NO FALLBACKS — spec/principles.md).
 */
function isClientPairingError(e: unknown): boolean {
  return (
    e instanceof CredentialBindingError ||
    e instanceof CredentialVerificationError ||
    e instanceof CredentialMissingExpError ||
    e instanceof CredentialFutureIatError ||
    e instanceof PairingKindRefusedError ||
    e instanceof PairingNonceExpiredError ||
    e instanceof PairingNonceUnknownError
  );
}

/**
 * Surface client types the pairing/enrolment routes accept, mapped to the
 * registry's `SurfaceKind`. The server is the credential authority and stamps
 * the kind into the minted credential — the client only declares what it IS.
 */
const CLIENT_TYPE_TO_SURFACE_KIND: Record<string, SurfaceKind> = {
  'surface-mobile': 'mobile',
  'surface-web': 'web',
  'surface-desktop': 'desktop',
  'surface-terminal': 'terminal',
  'surface-cli': 'terminal',
  'surface-voice-app': 'voice-app',
  'surface-voice-device': 'voice-device',
};

/** The apps a person drives. */
const PERSONS_APPS: readonly SurfaceKind[] = ['web', 'desktop', 'mobile'];

const ClientTypeSchema = z.enum([
  'surface-mobile',
  'surface-web',
  'surface-desktop',
  'surface-terminal',
  'surface-cli',
  'surface-voice-app',
  'surface-voice-device',
]);

/**
 * The device's own fixed identity (spec/10 § Surface linking): the app-scoped
 * Android id, the desktop app's OS machine id, a browser's stored id.
 */
const DeviceIdSchema = z.string().min(1).max(128);
/** What a device calls itself, in the list and in the prompt that lets it in. */
const LabelSchema = z.string().min(1).max(80);

const AccountBootstrapBody = z
  .object({
    clientType: ClientTypeSchema,
    devicePublicKey: z.string().min(1),
    deviceId: DeviceIdSchema,
    label: LabelSchema.optional(),
  })
  .strict();

const PairCodeStartBody = z
  .object({ slot: z.string().regex(PAIR_SLOT_RE), request: z.string().min(1).max(1024) })
  .strict();
const PairCodeFinishBody = z
  .object({
    attempt: z.string().min(1).max(64),
    proof: z.string().min(1).max(1024),
    sealed: z.string().min(1).max(4096),
  })
  .strict();
/** The server's own public address (no trailing slash), or ''. */
function serverPublicUrl(): string {
  return (process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '').replace(
    /\/+$/,
    '',
  );
}

const PairStartBody = z
  .object({
    short: z.boolean().optional(),
    /** The only client type the code may pair. Absent (an opener that does not know, and older apps): an app a person drives, or Patch Voice. */
    clientType: ClientTypeSchema.optional(),
  })
  .strict();

const PairCompleteBody = z
  .object({
    nonce: z.string().min(1),
    devicePublicKey: z.string().min(1),
    clientType: ClientTypeSchema,
    deviceId: DeviceIdSchema,
    label: LabelSchema.optional(),
  })
  .strict();

/** What a typed code's device seals with the session key: a pairing without its nonce. */
const PairCodeDeviceBody = PairCompleteBody.omit({ nonce: true });

const SignInRequestBody = z
  .object({
    clientType: ClientTypeSchema,
    deviceId: DeviceIdSchema,
    label: LabelSchema.optional(),
  })
  .strict();

const SignInRedeemBody = z
  .object({
    secret: z.string().min(1),
    code: z.string().min(1).max(12),
  })
  .strict();

/** The code whose file the machine's administrator made (`administrator.ts`). */
const RecoverBody = z.object({ code: z.string().min(32).max(128) }).strict();

const SignInCancelBody = z.object({ secret: z.string().min(1) }).strict();

const RevokeBody = z
  .object({
    id: z.string().min(1),
    /** Which the id names: surfaces and hosts are separate. Absent: the surface of that id, else the host. */
    kind: z.enum(['surface', 'host']).optional(),
  })
  .strict();

const JoinProgressBody = z
  .object({
    code: z.string().min(1),
    stage: z.enum(['connected', 'download', 'start', 'done', 'failed']),
    bytes: z.number().int().nonnegative().optional(),
    total: z.number().int().nonnegative().optional(),
    hostId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    message: z.string().max(500).optional(),
  })
  .strict();

const HostRegisterCompleteBody = z
  .object({
    nonce: z.string().min(1),
    hostId: z.string().min(1),
    label: z.string().min(1),
    /**
     * The host's own Ed25519 public key, base64url (spec/10 § Host
     * registration — "the host submits the nonce and its public key"). Minted
     * once on the host and kept in `~/.patch/daemon-identity.json`, so the
     * registry records WHICH host took this registration slot.
     */
    publicKey: z.string().min(1),
    /** `signHostRegistration` over the four fields above. Optional here so its absence is named. */
    signature: z.string().min(1).optional(),
  })
  .strict();

/**
 * TTL for a daemon-registration nonce. Reuses the surface pairing-nonce TTL
 * (5 min) so the QR-scan window matches the surface linking flow.
 */
const HOST_REGISTER_NONCE_TTL_MS = 5 * 60 * 1000;
/** How long the single-use code inside an Add a computer or server command stays good (spec/10 § Host registration). */
const HOST_JOIN_CODE_TTL_MS = 15 * 60 * 1000;
/** How long a slot is kept past its expiry, so a late attempt hears "expired" or "used", not "unknown". */
const HOST_REGISTER_SLOT_KEEP_MS = 60 * 60 * 1000;

/**
 * In-memory store for host registration codes. Keyed by nonce. A slot is ONLY
 * ever created by an authenticated route (spec/10 § Host registration — the
 * window is opened from a linked surface). It never holds a credential: the
 * daemonKey goes out once, in the answer to the request that redeemed the code.
 */
interface HostRegisterEntry {
  expiresAt: number;
  /** Set as the code is redeemed: a code registers exactly one host. */
  used: boolean;
}

class HostRegisterStore {
  private readonly entries = new Map<string, HostRegisterEntry>();

  /**
   * Reserve a surface-initiated registration slot — the host supplies its id at
   * `register/complete`. This is the ONLY way to open a registration window,
   * and it is reachable only behind `authed` (H1: an unauthenticated caller
   * cannot self-issue a registration nonce).
   */
  putPending(nonce: string, expiresAt: number, nowMs: number): void {
    this.sweep(nowMs);
    this.entries.set(nonce, { expiresAt, used: false });
  }

  get(nonce: string, nowMs: number): HostRegisterEntry | undefined {
    this.sweep(nowMs);
    return this.entries.get(nonce);
  }

  /** Forget every slot, so no code issued before now registers a host. */
  clear(): void {
    this.entries.clear();
  }

  /** Forget slots that expired over an hour ago. */
  private sweep(nowMs: number): void {
    for (const [nonce, entry] of this.entries) {
      if (entry.expiresAt + HOST_REGISTER_SLOT_KEEP_MS <= nowMs) this.entries.delete(nonce);
    }
  }
}

/** What a joining machine's installer reports, in the order it happens (spec/10 § Host registration). */
export type JoinStage = 'waiting' | 'connected' | 'download' | 'start' | 'done' | 'failed';

const JOIN_STAGE_ORDER: Record<JoinStage, number> = {
  waiting: 0,
  connected: 1,
  download: 2,
  start: 3,
  done: 4,
  failed: 4,
};

export interface JoinProgress {
  stage: JoinStage;
  /** Bytes of the host build fetched, and its size, once the download is reported. */
  bytes?: number;
  total?: number;
  hostId?: string;
  name?: string;
  message?: string;
  expiresAt: number;
}

/** What each command's installer has said so far, keyed by the join code. Re-derivable, so never fatal. */
class JoinProgressStore {
  private readonly entries = new Map<string, JoinProgress>();

  open(code: string, expiresAt: number): void {
    this.entries.set(code, { stage: 'waiting', expiresAt });
  }

  get(code: string, nowMs: number): (JoinProgress & { expired: boolean }) | undefined {
    for (const [c, e] of this.entries) {
      if (e.expiresAt + HOST_REGISTER_SLOT_KEEP_MS <= nowMs) this.entries.delete(c);
    }
    const e = this.entries.get(code);
    return e === undefined
      ? undefined
      : { ...e, expired: e.stage === 'waiting' && e.expiresAt <= nowMs };
  }

  /** Move forward only: a late, repeated or reordered report never walks the stages back. */
  report(code: string, next: Omit<JoinProgress, 'expiresAt'>): boolean {
    const e = this.entries.get(code);
    if (e === undefined) return false;
    if (e.stage === 'done' || e.stage === 'failed') return true;
    if (JOIN_STAGE_ORDER[next.stage] < JOIN_STAGE_ORDER[e.stage]) return true;
    this.entries.set(code, { ...e, ...next, expiresAt: e.expiresAt });
    return true;
  }
}

export interface AuthRoutesDeps {
  logger: Logger;
  /**
   * Whether a Manager folder is a folder on the Manager's home host; null
   * when it is (spec/06 § Manager prompt and folder).
   */
  /** A host has just been registered against the account. */
  hostRegistered?: (hostId: string) => Promise<void>;
  /** Why a host cannot be removed from the account, or null (spec/06). */
  removalRefusal?: (hostId: string) => Promise<string | null>;
  registry: Registry;
  presence: PresenceTracker;
  /** Each device's last speech-engine report, shown in Settings (spec/05 § Speech engines). */
  speechEngines?: SpeechEngineStore;
  /** Whether a device (voice device or screen) is connected to the control socket right now. */
  isDeviceOnline?: (surfaceId: string) => boolean;
  /** The firmware version a connected device reported when it connected; undefined when it is not connected. */
  deviceFirmware?: (surfaceId: string) => string | undefined;
  /**
   * spec/10 ## Revocation — used to terminate a revoked surface's live WS.
   * Optional only so unit tests can exercise the registry side in isolation;
   * production always wires the real hub.
   */
  terminateSurface?: (surfaceId: string) => boolean;
  /** Close a removed surface's device control socket and calls. */
  endDeviceSessions?: (surfaceId: string) => void;
  /** Close a surface's open sockets without signing it out: it dials again with the credential it holds now. */
  disconnectSurface?: (surfaceId: string) => void;
  /** Revoke a host and forget it everywhere (`areas/hosts.ts`). Says whether its link was open. */
  removeHost: (hostId: string, by: string) => boolean;
  /** Where the machine's administrator vouches for a recovery (tests, which are not run by root). */
  administrator?: AdministratorsFolder;
  /** What a recovery leaves that the next computer added would run (`left-by-recovery.ts`). */
  leftByRecovery: () => LeftByRecovery;
  /**
   * This server's reachability through a relay (`relay-service.ts`), when it has
   * one. With no public URL, a pairing code names the relay instead.
   */
  relay?: {
    info(): PairingRelay;
    /** Hold a pairing-code slot at the relay until `expiresAt` (spec/10 § Surface linking). */
    claimSlot(slot: string, expiresAt: number): Promise<void>;
  };
  /**
   * Holds a pairing-code slot for a server with a public address and no relay
   * channel: the slot names that address, and the typed code completes pairing
   * with this server directly over HTTPS (spec/10 § Short pairing code).
   */
  directSlots?: { claim(slot: string, expiresAt: number): Promise<void> };
  /**
   * What a new machine's install command needs from the server's own surroundings
   * (spec/11 § Host installation): its public address, and the version of the
   * host build it serves (null when none is published).
   */
  joinHost?: {
    publicUrl(): string;
    hostVersion(): string | null;
    /** Where the served host build's release publishes its installer; null when no signed release names one. */
    installer(): Promise<ReleaseInstaller | null>;
    /** Why the server could not check for releases, when its last check failed. */
    releaseProblem(): string | null;
  };
  /**
   * Tell every signed-in surface about a sign-in request (and its answer).
   * Production wires `WsHub.sendToAll`; without it requests are still stored,
   * but nothing shows the prompt.
   */
  broadcast?: (event: WireEvent) => number;
  /**
   * Wake the phone for a sign-in request, which a surface that is not open
   * cannot otherwise hear. Production wires the notification router.
   */
  pushSignInRequest?: (req: { id: string; title: string }) => Promise<void>;
  /** Where the account's own devices are, to judge a request's address against. */
  networks: DeviceNetworks;
  /** Override clock — tests inject deterministic time. */
  nowMs?: () => number;
  /** Optional pre-existing nonce store (tests). */
  nonceStore?: PairingNonceStore;
  /**
   * Host link — read for the Settings "host status + last heartbeat"
   * section (`GET /api/settings`). Optional only so unit tests can exercise
   * the registry side in isolation; production always wires the real link.
   */
  hostLink?: { status(): 'online' | 'offline'; lastConnectedAt(): number | null };
  /**
   * The account-wide preferences store (spec/01 § Responsibilities — Account
   * settings). Read into `GET /api/settings` and written by `PATCH`. Optional
   * only so unit tests can exercise the registry side in isolation; production
   * always wires it.
   */
  accountSettings?: SharedSettingsService;
}

export interface AuthRoutesHandle {
  nonceStore: PairingNonceStore;
  /** What the device asking to sign in calls itself. */
  signInLabel(id: string): string | undefined;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): AuthRoutesHandle {
  const nonceStore = deps.nonceStore ?? new InMemoryPairingNonceStore();
  const hostRegisterStore = new HostRegisterStore();
  const shortCodes = new ShortCodeStore();
  /** Slots tried for one code before the directory's refusal is passed on. */
  const SLOT_TRIES = 5;
  const joinProgress = new JoinProgressStore();
  const now = (): number => (deps.nowMs ? deps.nowMs() : Date.now());

  // ---- POST /api/auth/account ----
  // First-surface enrolment (spec/10 § User identity). The SERVER is the
  // credential authority: it generates the account Ed25519 keypair itself
  // (never taking a public key from the client) and MINTS the caller its first
  // surface credential with the account private key. The private key is
  // persisted server-side and NEVER returned. Reaching a fresh server is not
  // enough to own it: the route is the local administrator's.
  app.post(
    '/api/auth/account',
    { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = AccountBootstrapBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!isValidEd25519PublicKey(parsed.data.devicePublicKey)) {
        return reply.code(400).send({ error: 'invalid devicePublicKey' });
      }
      const surfaceKind = CLIENT_TYPE_TO_SURFACE_KIND[parsed.data.clientType];
      // ClientTypeSchema's enum is exactly CLIENT_TYPE_TO_SURFACE_KIND's key
      // set, so a parsed clientType always maps — unreachable via the public
      // API; defensive-only against the two falling out of sync.
      /* v8 ignore next 3 */
      if (!surfaceKind) {
        return reply.code(400).send({ error: `unsupported clientType: ${parsed.data.clientType}` });
      }
      if (deps.registry.getAccount() !== null) {
        return reply.code(409).send({ error: 'account already bootstrapped' });
      }
      let account;
      try {
        account = deps.registry.bootstrapAccount({ keypair: generateUserKeypair(), nowMs: now() });
      } catch (e) {
        if (e instanceof AccountConflictError) {
          return reply.code(409).send({ error: 'account already bootstrapped' });
        }
        throw e;
      }
      const accountPrivateKey = deps.registry.getAccountPrivateKey();
      if (!accountPrivateKey) {
        // Just bootstrapped — the private key must be present. Absence is an
        // internal bug, not a client error (NO FALLBACK).
        throw new Error('bootstrapAccount succeeded but no account private key is available');
      }
      const label = parsed.data.label ?? surfaceKind;
      const surfaceId = ulid();
      const issuedAt = Math.floor(now() / 1000);
      const credential = await mintSurfaceCredential({
        userPrivateKey: accountPrivateKey,
        surfaceId,
        surfaceKind,
        label,
        now: issuedAt,
      });
      deps.registry.pairSurface({
        surfaceId,
        surfaceKind,
        label,
        issuedAt,
        deviceId: parsed.data.deviceId,
      });
      deps.logger.info(
        { accountId: account.accountId, surfaceId, surfaceKind },
        'account bootstrapped + first surface enrolled',
      );
      return reply.code(200).send({ account, credential, surfaceId });
    },
  );

  const NO_ACCOUNT = { error: 'this server has no account yet' };

  /** Opens a pairing window for these kinds of surface, and says what the new device is shown. */
  const openPairing = (
    { nonce, expiresAt }: ReturnType<typeof createPairingNonce>,
    surfaceKinds: readonly SurfaceKind[],
  ) => {
    nonceStore.put({ nonce, expiresAt, surfaceKinds });
    deps.logger.info({ nonce: nonce.slice(0, 8) + '…' }, 'pairing nonce issued');
    // The whole `patch-pair://` code, when the server knows how a new device
    // should reach it: its public address, else its relay. A surface that
    // draws the QR uses this instead of working an address out for itself.
    const publicUrl = serverPublicUrl();
    const uri = publicUrl
      ? encodePairingUri({ nonce, server: publicUrl })
      : deps.relay
        ? encodePairingUri({ nonce, relay: deps.relay.info() })
        : undefined;
    return { nonce, expiresAt, ...(uri ? { uri } : {}) };
  };

  /** Ends a surface's credential and its live connections. Undefined: there is no such surface. */
  const signOut = (surfaceId: string): { terminated: boolean } | undefined => {
    if (!deps.registry.revokeSurface(surfaceId)) return undefined;
    // The credential is dead above; its live socket goes too, so it stops now
    // and not at its next reconnect.
    deps.endDeviceSessions?.(surfaceId);
    return { terminated: deps.terminateSurface?.(surfaceId) ?? false };
  };

  // ---- POST /api/auth/pair/start ----
  // Open a pairing window (spec/10 § Surface linking). Authenticated with the
  // opener's own surface credential: any app may link another. The
  // opener does NOT know the new surface's public key, so the nonce binds only
  // to itself + a 5-min expiry; the device key is bound at /pair/complete.
  app.post(
    '/api/auth/pair/start',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    authed(deps.registry, async (req, reply) => {
      const asked = PairStartBody.safeParse(req.body ?? {});
      if (!asked.success) {
        return reply.code(400).send({ error: 'invalid body', issues: asked.error.issues });
      }
      const { clientType } = asked.data;
      const created = createPairingNonce({ nowMs: now() });
      // Before anything is waited for: a recovery meanwhile ends every way in that is recorded.
      const opened = openPairing(
        created,
        clientType ? [CLIENT_TYPE_TO_SURFACE_KIND[clientType]!] : [...PERSONS_APPS, 'voice-app'],
      );
      // A short code (spec/10 § Surface linking) is for a device that types it, and
      // reaches this server through the relay: with no relay there is nothing for it to resolve through.
      let shortCode: string | undefined;
      if (asked.data.short) {
        // Held through the relay channel when the server has one, else at its public
        // address. The code is registered to whichever of the two a device connects to.
        const publicAddress = serverPublicUrl();
        const at = deps.relay
          ? {
              server: { serverKey: deps.relay.info().serverKey },
              claim: (slot: string) => deps.relay!.claimSlot(slot, created.expiresAt),
            }
          : deps.directSlots && publicAddress
            ? {
                server: { server: publicAddress },
                claim: (slot: string) => deps.directSlots!.claim(slot, created.expiresAt),
              }
            : null;
        if (!at) {
          return reply.code(409).send({
            error:
              'A typed code needs this server to have a public address (PATCH_PUBLIC_URL) or a relay (PATCH_RELAY_URL), and it has neither.',
          });
        }
        // A full slot refuses a new claim, so another code in another slot is tried.
        for (let tries = 1; shortCode === undefined; tries++) {
          const issued = await shortCodes.issue(created.nonce, created.expiresAt, at.server, now());
          try {
            await at.claim(issued.slot);
            shortCode = formatShortCode(issued);
          } catch (e) {
            shortCodes.drop(issued.slot);
            if (e instanceof PairSlotFullError && tries < SLOT_TRIES) continue;
            return reply.code(502).send({ error: (e as Error).message });
          }
        }
      }
      return reply.code(200).send({ ...opened, ...(shortCode ? { code: shortCode } : {}) });
    }),
  );

  // ---- POST /api/auth/local/pair ----
  // Pairs the account's first app from the server's own machine. An agent running as the server's user can read
  // the secret, so once there has been an app, signed out since or not, only an app lets in another.
  app.post(
    '/api/auth/local/pair',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (_req, reply) => {
      if (!deps.registry.getAccount()) return reply.code(409).send(NO_ACCOUNT);
      if (deps.registry.listSurfaces().some(isPersonsApp)) {
        return reply.code(403).send({
          error: 'needs_app',
          message:
            'Sign in on the new device, and approve it from an app that is already signed in.',
        });
      }
      return reply.code(200).send(openPairing(createPairingNonce({ nowMs: now() }), PERSONS_APPS));
    },
  );

  // ---- POST /api/auth/local/recover ----
  // For a person who can use none of their apps, from the server's own machine
  // (spec/10 § Local credentials), where its administrator has vouched for them.
  // Whoever holds the account is put off it, with every way in that was opened
  // and not yet used and the keys that could make another, and one app is paired.
  app.post(
    '/api/auth/local/recover',
    { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (!deps.registry.getAccount()) return reply.code(409).send(NO_ACCOUNT);
      const body = RecoverBody.safeParse(req.body);
      const vouched =
        body.success &&
        administratorVouches(body.data.code, deps.registry.keysReplacedAt(), deps.administrator);
      if (!vouched) {
        return reply.code(403).send({
          error: 'needs_administrator',
          message:
            "Recovery needs this machine's administrator. Run `patch-server pair --recover` here.",
        });
      }
      const surfaces = deps.registry.listSurfaces().filter((s) => s.revoked !== true);
      const hostIds = deps.registry.registeredHostIds();
      nonceStore.clear();
      hostRegisterStore.clear();
      signInStore.clear();
      deps.registry.replaceKeys();
      for (const { surfaceId } of surfaces) signOut(surfaceId);
      for (const hostId of hostIds) deps.removeHost(hostId, 'recovery');
      const ended = { signedOut: surfaces.length, hostsRemoved: hostIds.length };
      deps.logger.warn(ended, 'every device and host put off the account from the server itself');
      return reply.code(200).send({
        ...openPairing(createPairingNonce({ nowMs: now() }), PERSONS_APPS),
        ...ended,
        left: deps.leftByRecovery(),
      });
    },
  );

  // The pairing both routes below end in: the nonce (typed as a short code or
  // scanned) is checked, and the new surface's credential minted.
  const finishPairing = async (
    input: unknown,
    onPaired?: () => void,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const account = deps.registry.getAccount();
    if (!account) {
      return { status: 400, body: { error: 'no account bootstrapped' } };
    }
    const parsed = PairCompleteBody.safeParse(input);
    if (!parsed.success) {
      return { status: 400, body: { error: 'invalid body', issues: parsed.error.issues } };
    }
    if (!isValidEd25519PublicKey(parsed.data.devicePublicKey)) {
      return { status: 400, body: { error: 'invalid devicePublicKey' } };
    }
    const surfaceKind = CLIENT_TYPE_TO_SURFACE_KIND[parsed.data.clientType];
    // ClientTypeSchema's enum is exactly CLIENT_TYPE_TO_SURFACE_KIND's key
    // set, so a parsed clientType always maps — unreachable via the public
    // API; defensive-only against the two falling out of sync.
    /* v8 ignore next 3 */
    if (!surfaceKind) {
      return {
        status: 400,
        body: { error: `unsupported clientType: ${parsed.data.clientType}` },
      };
    }
    const accountPrivateKey = deps.registry.getAccountPrivateKey();
    if (!accountPrivateKey) {
      throw new Error('account exists but no account private key is available');
    }
    const label = parsed.data.label ?? surfaceKind;
    const surfaceId =
      deps.registry.surfaceIdForDevice(parsed.data.deviceId, parsed.data.devicePublicKey) ?? ulid();
    // Bad client input (expired/unknown nonce, malformed device key) → 400.
    // Anything else (I/O failure, internal bug) is NOT a bad request: rethrow
    // so it surfaces as a real 500 via the app error handler rather than being
    // mislabelled as client error (NO FALLBACKS — spec/principles.md).
    let result: { credential: string; surfaceId: string };
    const pairedAt = now();
    try {
      result = await completePairing({
        nonce: parsed.data.nonce,
        devicePublicKey: parsed.data.devicePublicKey,
        surface: { kind: surfaceKind, label, surfaceId },
        accountPrivateKey,
        nonceStore,
        nowMs: pairedAt,
      });
    } catch (e) {
      if (isClientPairingError(e)) {
        return { status: 400, body: { error: (e as Error).message } };
      }
      throw e;
    }
    onPaired?.();
    deps.registry.pairSurface({
      surfaceId: result.surfaceId,
      surfaceKind,
      label,
      issuedAt: Math.floor(pairedAt / 1000),
      deviceId: parsed.data.deviceId,
      // The phone apps keep the key they pair with. The desktop app's join does not.
      ...(surfaceKind === 'mobile' || surfaceKind === 'voice-app'
        ? { devicePublicKey: parsed.data.devicePublicKey }
        : {}),
    });
    deps.disconnectSurface?.(result.surfaceId);
    deps.logger.info({ surfaceId: result.surfaceId, surfaceKind }, 'surface paired');
    return {
      status: 200,
      body: {
        credential: result.credential,
        accountId: account.accountId,
        surfaceId: result.surfaceId,
      },
    };
  };

  // ---- POST /api/auth/pair/complete ----
  // The new surface submits { nonce, devicePublicKey, clientType }. The SERVER
  // mints its credential with the account private key, binding the nonce + the
  // device public key, then single-use consumes the nonce. NO bearer required —
  // the unlinked surface has no credential yet; the nonce is the capability.
  app.post(
    '/api/auth/pair/complete',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const out = await finishPairing(req.body);
      return reply.code(out.status).send(out.body);
    },
  );

  // ---- POST /api/auth/renew ----
  // A fresh credential for one that expired or is about to (spec/10 § Renewal).
  // NO bearer: an expired credential cannot pass `authed`. The capability is the
  // signature by the device key the credential is bound to. Refused for good
  // (403) when the credential is forged, unbound, revoked or its surface gone;
  // the surface then pairs again.
  const RenewBody = z.object({
    credential: z.string().min(1),
    at: z.number().int(),
    signature: z.string().min(1),
  });
  app.post(
    '/api/auth/renew',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = RenewBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const account = deps.registry.getAccount();
      const accountPrivateKey = deps.registry.getAccountPrivateKey();
      if (!account || !accountPrivateKey) {
        return reply.code(403).send({ error: 'no account' });
      }
      const result = await renewSurfaceCredential({
        ...parsed.data,
        userPublicKey: account.userPublicKey,
        userPrivateKey: accountPrivateKey,
        refused: (claims) =>
          deps.registry.surfaceCredentialRefusal(claims) !== null ||
          !deps.registry.surfaceKeyAllows(claims.surface_id, claims.surface_pubkey),
        now: Math.floor(now() / 1000),
      });
      if (!result.ok) {
        deps.logger.warn({ reason: result.reason }, 'credential renewal refused');
        return reply.code(403).send({ error: result.reason });
      }
      deps.registry.recordSurfaceKey(result.surfaceId, result.surfacePubkey);
      deps.logger.info({ surfaceId: result.surfaceId }, 'surface credential renewed');
      return reply.code(200).send({ credential: result.credential });
    },
  );

  // ---- POST /api/auth/device-key ----
  // Bind the caller's live credential to its device key, so it can be renewed
  // when it runs out (spec/10 § Renewal). Every surface whose credential is not
  // bound to a key it holds calls this once it is connected: an account's first
  // device, sign-in by approval, a desktop join. Authenticated
  // with the credential itself; the body proves the caller holds the key.
  const DeviceKeyBody = z.object({
    publicKey: z.string().refine(isValidEd25519PublicKey, 'not an Ed25519 public key'),
    at: z.number().int(),
    signature: z.string().min(1),
  });
  app.post(
    '/api/auth/device-key',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    surfaceAuthed(deps.registry, async (req, reply, auth) => {
      const parsed = DeviceKeyBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const accountPrivateKey = deps.registry.getAccountPrivateKey();
      const account = deps.registry.getAccount();
      if (!account || !accountPrivateKey) return reply.code(403).send({ error: 'no account' });
      const credential = (req.headers.authorization ?? '').slice('Bearer '.length).trim();
      const nowSec = Math.floor(now() / 1000);
      if (!deps.registry.surfaceBindAllows(auth, parsed.data.publicKey, nowSec)) {
        deps.logger.warn({ surfaceId: auth.surfaceId }, 'device key refused: binding is closed');
        return reply.code(403).send({ error: 'this credential cannot bind a new device key' });
      }
      const result = await bindDeviceKey({
        ...parsed.data,
        credential,
        userPublicKey: account.userPublicKey,
        userPrivateKey: accountPrivateKey,
        now: nowSec,
      });
      if (!result.ok) {
        deps.logger.warn(
          { surfaceId: auth.surfaceId, reason: result.reason },
          'device key refused',
        );
        return reply.code(403).send({ error: result.reason });
      }
      deps.registry.recordSurfaceKey(result.surfaceId, parsed.data.publicKey);
      // A screen or TV that signs its calls is held to the key from this one on.
      const bound = { surface_id: auth.surfaceId, surface_kind: auth.surfaceKind };
      requestUnproved(deps.registry, bound, credential, proofOf(req), nowSec);
      deps.logger.info({ surfaceId: result.surfaceId }, 'device key bound');
      return reply.code(200).send({ credential: result.credential });
    }),
  );

  // ---- POST /api/auth/pair/code/start and /finish ----
  // The same, for a device that was given a short code to type (spec/10 § Short
  // pairing code) instead of a nonce. The code never arrives: the two requests
  // are a key exchange proving the device has it, and what follows the proof is
  // sealed with the exchange's session key. NO bearer: the code is the
  // capability. Every start is a guess, and `ShortCodeStore` counts them.
  const CODE_GONE = 'That code has expired or been used. Make a new one on your other device.';
  const limits = {
    rateLimit: { max: PAIR_CODE_REQUESTS_PER_MINUTE, timeWindow: '1 minute' },
    boundsOwnTotal: true,
  } as const;
  app.post('/api/auth/pair/code/start', { config: limits }, async (req, reply) => {
    const parsed = PairCodeStartBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
    }
    let begun;
    try {
      begun = await shortCodes.start(
        parsed.data.slot,
        parsed.data.request,
        callerKey(req.peer),
        now(),
      );
    } catch (e) {
      deps.logger.warn(
        { slot: parsed.data.slot, err: (e as Error).message },
        'pairing code: bad message',
      );
      return reply.code(400).send({ error: 'not a pairing-code message' });
    }
    if (!begun) return reply.code(410).send({ error: CODE_GONE });
    return reply.code(200).send(begun);
  });

  app.post('/api/auth/pair/code/finish', { config: limits }, async (req, reply) => {
    const parsed = PairCodeFinishBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
    }
    const proved = await shortCodes.finish(parsed.data.attempt, parsed.data.proof, now());
    if (!proved.ok) {
      deps.logger.warn({ reason: proved.reason }, 'pairing code refused');
      return proved.reason === 'wrong'
        ? reply.code(400).send({ error: 'That code is not right. Check it and try again.' })
        : reply.code(410).send({ error: CODE_GONE });
    }
    let opened: unknown;
    try {
      opened = openTypedCode(proved.sessionKey, 'device', parsed.data.sealed);
    } catch (e) {
      deps.logger.warn({ err: (e as Error).message }, 'pairing code: the device key was altered');
      return reply.code(400).send({ error: 'the message was altered on the way' });
    }
    const device = PairCodeDeviceBody.safeParse(opened);
    if (!device.success) {
      return reply.code(400).send({ error: 'invalid body', issues: device.error.issues });
    }
    const out = await finishPairing({ ...device.data, nonce: proved.nonce }, () =>
      shortCodes.drop(proved.slot),
    );
    return reply
      .code(out.status)
      .send(
        out.status === 200
          ? { sealed: sealTypedCode(proved.sessionKey, 'server', out.body) }
          : out.body,
      );
  });

  // ---- Sign-in by approval from another device (spec/10 § Surface linking) ----
  // The new device asks, a signed-in one allows and shows a six-digit code, the
  // person types it in, and the new device collects its credential.
  const signInStore = new SignInRequestStore({
    file: deps.registry.dataDir ? join(deps.registry.dataDir, 'signin-requests.json') : undefined,
    logger: deps.logger,
    nowMs: deps.nowMs,
  });
  const SIGNIN_LOG_FIELDS = (id: string): { request: string } => ({
    request: id.slice(0, 6) + '…',
  });

  // POST /api/auth/signin/request — no bearer: the asking device has none.
  app.post(
    '/api/auth/signin/request',
    {
      config: {
        rateLimit: { max: 5, timeWindow: '1 minute' },
      },
    },
    async (req, reply) => {
      if (!deps.registry.getAccount()) {
        return reply.code(400).send({ error: 'no account bootstrapped' });
      }
      const parsed = SignInRequestBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const label = parsed.data.label ?? parsed.data.clientType.replace('surface-', '');
      const ip = req.peer.address;
      const context: SignInContext = {
        requestedAt: now(),
        ...(await deps.networks.judge(req.peer)),
      };
      let created;
      let secret: string;
      let superseded: string[];
      try {
        ({
          request: created,
          secret,
          superseded,
        } = signInStore.create(
          label,
          parsed.data.deviceId,
          CLIENT_TYPE_TO_SURFACE_KIND[parsed.data.clientType]!,
          context,
          callerKey(req.peer),
          now(),
        ));
      } catch (e) {
        if (e instanceof TooManySignInRequestsError) {
          return reply.code(429).send({ error: e.message });
        }
        throw e;
      }
      for (const id of superseded)
        deps.broadcast?.({ type: 'signin.resolved', id, outcome: 'superseded' });
      deps.logger.info(
        {
          ...SIGNIN_LOG_FIELDS(created.id),
          label: created.label,
          clientIp: ip,
        },
        'sign-in requested',
      );
      deps.broadcast?.({
        type: 'signin.requested',
        id: created.id,
        label: askerName(created),
        expiresAt: created.expiresAt,
      });
      if (deps.pushSignInRequest) {
        deps
          .pushSignInRequest({
            id: created.id,
            title: signInPrompt(askerName(created), context).title,
          })
          .catch((err: unknown) => {
            deps.logger.warn({ err: (err as Error).message }, 'sign-in request: push failed');
          });
      }
      return reply.code(200).send({
        id: created.id,
        secret,
        expiresAt: created.expiresAt,
      });
    },
  );

  // GET /api/auth/signin/:id/state — the asking device polls for the answer,
  // with its secret in the `x-signin-secret` header. A host's CLI below
  // protocol 21 sends `?secret=` instead; that form goes with those hosts.
  app.get(
    '/api/auth/signin/:id/state',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const header = req.headers['x-signin-secret'];
      // The query form cannot be switched off while the minimum is still below 21.
      /* v8 ignore next */
      const query = MIN_HOST_PROTOCOL < 21 ? (req.query as { secret?: string }).secret : undefined;
      const secret = (typeof header === 'string' ? header : query) ?? '';
      const state = signInStore.stateFor(id, secret, now());
      if (state === undefined) return reply.code(404).send({ error: 'unknown sign-in request' });
      return reply.code(200).send({ state });
    },
  );

  // POST /api/auth/signin/:id/cancel — the asking device gives up, so a prompt
  // or code still showing on another device closes.
  app.post(
    '/api/auth/signin/:id/cancel',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const parsed = SignInCancelBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!signInStore.withdraw(id, parsed.data.secret, now())) {
        return reply.code(404).send({ error: 'unknown sign-in request' });
      }
      deps.logger.info(SIGNIN_LOG_FIELDS(id), 'sign-in cancelled by the asking device');
      deps.broadcast?.({ type: 'signin.resolved', id, outcome: 'denied' });
      return reply.code(200).send({ ok: true });
    },
  );

  // POST /api/auth/signin/:id/redeem — the typed code for a credential.
  app.post(
    '/api/auth/signin/:id/redeem',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const parsed = SignInRedeemBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const result = signInStore.redeem(id, parsed.data.secret, parsed.data.code, now());
      if (!result.ok) {
        if (result.reason === 'locked') {
          deps.broadcast?.({ type: 'signin.resolved', id, outcome: 'denied' });
        }
        const status =
          result.reason === 'unknown' ? 404 : result.reason === 'wrong_code' ? 403 : 409;
        return reply.code(status).send({ error: result.reason });
      }
      const account = deps.registry.getAccount();
      const accountPrivateKey = deps.registry.getAccountPrivateKey();
      if (!account || !accountPrivateKey) {
        throw new Error('sign-in redeemed but the account has no private key');
      }
      const { label, deviceId, surfaceKind } = result.request;
      const surfaceId = ulid();
      const issuedAt = Math.floor(now() / 1000);
      const credential = await mintSurfaceCredential({
        userPrivateKey: accountPrivateKey,
        surfaceId,
        surfaceKind,
        label,
        now: issuedAt,
      });
      deps.registry.pairSurface({
        surfaceId,
        surfaceKind,
        label,
        issuedAt,
        deviceId,
      });
      deps.broadcast?.({ type: 'signin.resolved', id, outcome: 'signed-in' });
      deps.logger.info({ surfaceId, ...SIGNIN_LOG_FIELDS(id) }, 'surface signed in by approval');
      return reply.code(200).send({ credential, accountId: account.accountId, surfaceId });
    },
  );

  // POST /api/auth/local/credential — a credential for something running on
  // the server's own machine, issued without another device's approval
  // (spec/10 § Local credentials). One surface per label: issuing again renews
  // it, and a label whose device was removed stays removed.
  const LocalCredentialBody = z.object({ label: z.string().trim().min(1).max(64) });
  app.post(
    '/api/auth/local/credential',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = LocalCredentialBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      let surfaceId: string;
      try {
        surfaceId = localSurfaceId(parsed.data.label);
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
      if (deps.registry.isSurfaceRevoked(surfaceId)) {
        return reply.code(409).send({
          error: `"${parsed.data.label}" was removed from Linked devices; issue one under another label`,
        });
      }
      const account = deps.registry.getAccount();
      const accountPrivateKey = deps.registry.getAccountPrivateKey();
      if (!account || !accountPrivateKey) {
        return reply.code(409).send(NO_ACCOUNT);
      }
      const issuedAt = Math.floor(now() / 1000);
      const credential = await mintSurfaceCredential({
        userPrivateKey: accountPrivateKey,
        surfaceId,
        surfaceKind: 'web',
        label: parsed.data.label,
        now: issuedAt,
      });
      deps.registry.upsertSurface({
        surfaceId,
        surfaceKind: 'web',
        label: parsed.data.label,
        issuedAt,
      });
      deps.logger.info({ surfaceId }, 'local credential issued');
      return reply.code(200).send({ credential, accountId: account.accountId, surfaceId });
    },
  );

  // GET /api/auth/signin/pending — a signed-in surface asks what is waiting
  // (it may have connected after the live event, or come from a push).
  app.get(
    '/api/auth/signin/pending',
    authed(deps.registry, async (req, reply) => {
      return reply.code(200).send({
        requests: signInStore.pending(now()).map((r) => ({
          id: r.id,
          label: askerName(r),
          expiresAt: r.expiresAt,
          context: r.context,
        })),
      });
    }),
  );

  // POST /api/auth/signin/:id/approve — returns the code to type on the new device.
  app.post(
    '/api/auth/signin/:id/approve',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    authed(deps.registry, async (req, reply, auth) => {
      const { id } = req.params as { id: string };
      const approved = signInStore.approve(id, now());
      if (!approved) return reply.code(404).send({ error: 'no such pending sign-in request' });
      deps.logger.info(
        { approvedBy: senderOf(auth), ...SIGNIN_LOG_FIELDS(id) },
        'sign-in approved',
      );
      deps.broadcast?.({ type: 'signin.resolved', id, outcome: 'approved' });
      return reply.code(200).send({ code: approved.code, label: approved.label });
    }),
  );

  // POST /api/auth/signin/:id/deny
  app.post(
    '/api/auth/signin/:id/deny',
    authed(deps.registry, async (req, reply, auth) => {
      const { id } = req.params as { id: string };
      if (!signInStore.deny(id, now())) {
        return reply.code(404).send({ error: 'no such pending sign-in request' });
      }
      deps.logger.info({ deniedBy: senderOf(auth), ...SIGNIN_LOG_FIELDS(id) }, 'sign-in denied');
      deps.broadcast?.({ type: 'signin.resolved', id, outcome: 'denied' });
      return reply.code(200).send({ ok: true });
    }),
  );

  // ---- POST /api/auth/revoke ----
  app.post(
    '/api/auth/revoke',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = RevokeBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      // Ending someone else's credential takes its own scope; without it a caller signs itself out and nothing else.
      const self =
        !isAgents(auth) && parsed.data.id === senderOf(auth) && parsed.data.kind !== 'host';
      if (!self && !auth.scopes.includes('revoke')) {
        return replyForbidden(req, reply);
      }
      // Unnamed, it is the surface of that id when there is one, else the host.
      const isSurface = parsed.data.kind
        ? parsed.data.kind === 'surface'
        : deps.registry.getSurface(parsed.data.id) !== undefined;
      // The Manager's host is not revoked while another host remains.
      const refusal =
        !isSurface && deps.registry.isRegisteredHost(parsed.data.id)
          ? await deps.removalRefusal?.(parsed.data.id)
          : null;
      if (refusal) {
        return reply
          .code(409)
          .send({ error: 'manager_home', message: refusal, hostId: parsed.data.id });
      }
      const { id } = parsed.data;
      const revokeHost = () =>
        deps.registry.getDaemonKey(id)
          ? {
              terminated: deps.registry.isRegisteredHost(id) && deps.removeHost(id, senderOf(auth)),
            }
          : undefined;
      const ended = isSurface ? signOut(id) : revokeHost();
      if (!ended) {
        return reply.code(404).send({ error: `no surface or host with id=${id}` });
      }
      deps.logger.info(
        { revokedBy: senderOf(auth), target: id, ...ended },
        'surface/daemon revoked',
      );
      return reply.code(200).send({ ok: true });
    }),
  );

  // ---- GET /api/auth/me ----
  app.get(
    '/api/auth/me',
    called(async (req, reply, auth) => {
      const account = deps.registry.getAccount();
      // A host or an agent is told the account and which host it is; it is not a surface.
      if ('hostId' in auth) return reply.code(200).send({ account, host: { hostId: auth.hostId } });
      // The caller authenticated, so its record exists.
      const surface = deps.registry.getSurface(auth.surfaceId);
      if (!surface) throw new Error(`authenticated surface ${auth.surfaceId} has no record`);
      return reply.code(200).send({ account, surface });
    }),
  );

  const settingsFor = (caller: AuthedCaller) =>
    deps.accountSettings && settingsReadBy(caller, deps.accountSettings);

  // ---- GET /api/settings ----
  // Aggregates the read-only state the Settings page renders (spec/14 ##
  // Routes + design/web-lo-fi-settings.html): account, linked devices (with
  // live presence), push-token count, and host liveness + last-heartbeat.
  // NO FALLBACK — every field is real server-held state. Same surface-JWT
  // gate as /api/auth/me.
  app.get(
    '/api/settings',
    authed(deps.registry, async (req, reply, auth) => {
      // A voice-only app and a screen are shown the preferences they read and nothing else of the account.
      const cut = settingsSentTo(auth);
      if (cut) {
        const all = deps.accountSettings?.changedEvent();
        return reply.code(200).send({
          devices: [],
          push: { tokenCount: 0 },
          preferences: cut(all?.settings ?? DEFAULT_SETTINGS),
          ...(all && {
            shared: { version: all.version, secrets: { providerKeys: keysHeld(all) } },
          }),
        });
      }
      const seen = settingsFor(auth);
      const account = deps.registry.getAccount();
      // Linked devices: non-revoked surfaces joined with their live presence.
      const presenceById = new Map(deps.presence.snapshot().map((p) => [p.surfaceId, p] as const));
      const devices = deps.registry
        .listSurfaces()
        .filter((s) => s.revoked !== true)
        .map((s) => {
          const p = presenceById.get(s.surfaceId);
          return {
            surfaceId: s.surfaceId,
            surfaceKind: s.surfaceKind,
            label: s.label,
            issuedAt: s.issuedAt,
            // When it last connected, to the hour; null until it has (a new voice device waiting to be set up).
            lastSeenAt: s.lastSeenAt ?? null,
            // Expo reported its push token dead: it cannot receive notifications until it mints a new one.
            ...(s.pushDead ? { pushDead: { reason: s.pushDead.reason, at: s.pushDead.at } } : {}),
            // A device holds a control socket, not a surface socket.
            status: isDeviceSurfaceKind(s.surfaceKind)
              ? deps.isDeviceOnline?.(s.surfaceId)
                ? 'online'
                : 'offline'
              : (p?.status ?? 'offline'),
            lastHeartbeat: p?.lastHeartbeat ?? null,
            ...(isDeviceSurfaceKind(s.surfaceKind) && deps.deviceFirmware?.(s.surfaceId)
              ? { fwVersion: deps.deviceFirmware(s.surfaceId) }
              : {}),
            isCurrent: s.surfaceId === senderOf(auth),
            // Absent: the device has never reported (spec/05 § Speech engines).
            ...(() => {
              const r = deps.speechEngines?.get(s.surfaceId);
              return r ? { speechEngines: r } : {};
            })(),
            // spec/09 § Presence heuristic — only a computer has input presence.
            ...(s.surfaceKind === 'web' || s.surfaceKind === 'desktop'
              ? { presence: deps.presence.computerOf(auth.accountId, s.surfaceId, s.surfaceKind) }
              : {}),
          };
        });
      // authed already throws (401) when no account exists and there is
      // no await in between, so `account` is guaranteed non-null below — the
      // `: 0` / `: undefined` fallback arms are unreachable via the public API.
      /* v8 ignore next 2 */
      const pushTokens = account ? deps.registry.listPushTokens(account.accountId).length : 0;
      const hostRegistered = deps.registry.registeredHostIds().length > 0;
      const hostStatus = deps.hostLink ? deps.hostLink.status() : 'offline';
      const hostLastConnectedAt = deps.hostLink ? deps.hostLink.lastConnectedAt() : null;

      return reply.code(200).send({
        account,
        devices,
        push: { tokenCount: pushTokens },
        daemon: {
          registered: hostRegistered,
          status: hostStatus,
          lastConnectedAt: hostLastConnectedAt,
        },
        // Configurable project-launch folders (Settings → Project folders; offered
        // first by the new-chat folder picker — spec/04 § Folders).
        // `account` is guaranteed non-null here (see the pushTokens comment
        // above) — the `: []` fallback is unreachable via the public API.
        /* v8 ignore next */
        projectFolders: account ? deps.registry.getProjectFolders(account.accountId) : [],
        // Account-wide preferences (spec/14 § `/settings` details — Manager).
        preferences: seen?.settings ?? DEFAULT_SETTINGS,
        // The rest of the shared settings a surface may see (spec/01 § Settings):
        // secrets as source and last four only, and each host's applied version.
        ...(seen ? (({ type: _type, settings: _settings, ...shared }) => ({ shared }))(seen) : {}),
      });
    }),
  );

  // ---- PATCH /api/settings ----
  // Write the account-wide preferences. A partial body: only the named keys
  // change. Same surface-JWT gate as the GET. NO FALLBACK — a body that does
  // not parse is a 400 naming the problem, never a silently-ignored write.
  app.patch(
    '/api/settings',
    authed(deps.registry, async (req, reply, auth) => {
      if (!deps.accountSettings) {
        return reply.code(503).send({ error: 'account settings are not configured' });
      }
      const parsed = SharedSettingsPatch.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_input', message: parsed.error.message });
      }
      // Committed here and pushed to every host as a snapshot (spec/01 § Settings).
      try {
        await deps.accountSettings.update(parsed.data, { person: isPerson(auth) });
        return reply.code(200).send({ preferences: settingsFor(auth)?.settings });
      } catch (e) {
        if (e instanceof SettingsError) {
          return reply.code(e.status).send({ error: e.code, message: e.message });
        }
        throw e;
      }
    }),
  );

  // ---- PUT /api/auth/folders ----
  // Replace the account's configured project-launch folder list. Auth-gated
  // (same surface-JWT as /api/settings). Body: { folders: string[] }.
  app.put(
    '/api/auth/folders',
    authed(deps.registry, async (req, reply) => {
      const account = deps.registry.getAccount();
      // authed already throws (401) when no account exists, so account is
      // guaranteed non-null here — unreachable via the public API.
      /* v8 ignore next */
      if (!account) return reply.code(400).send({ error: 'no account bootstrapped' });
      const body = req.body as { folders?: unknown } | null;
      if (
        !body ||
        !Array.isArray(body.folders) ||
        !body.folders.every((f) => typeof f === 'string')
      ) {
        return reply.code(400).send({ error: 'folders must be an array of strings' });
      }
      deps.registry.setProjectFolders(account.accountId, body.folders as string[], now());
      return reply.code(200).send({ folders: deps.registry.getProjectFolders(account.accountId) });
    }),
  );

  // ---- GET /api/presence ----
  app.get(
    '/api/presence',
    called(async (req, reply) => {
      const share = (deps.accountSettings?.current() ?? DEFAULT_SETTINGS).shareAppVersions === true;
      const presence = presenceForReaders(deps.presence.snapshot(), share);
      return reply.code(200).send({ presence });
    }),
  );

  // ---- POST /api/auth/daemon/pair/start ----
  // spec/10 § Host registration + spec/14 `/settings` → "add-daemon QR". This
  // is the ONLY way to open a daemon-registration window: the already-linked web
  // surface mints a genuine, single-use, server-issued daemon-registration nonce
  // and renders it as a QR. The host scans it
  // (`patch host start --pair <code>`), so the registration window is always
  // opened from a trusted, authenticated linked surface (H1 — there is no
  // unauthenticated daemon-initiated register/start). Surface-JWT gated (same as
  // /api/settings). The host binds its own hostId at register/complete time,
  // so none is required here.
  app.post(
    '/api/auth/daemon/pair/start',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    authed(deps.registry, async (req, reply) => {
      // authed already throws (401) when no account exists, so by the
      // time we get here an account is guaranteed — unreachable via the
      // public API; defensive-only against a future authed refactor.
      /* v8 ignore next 3 */
      if (deps.registry.getAccount() === null) {
        return reply.code(400).send({ error: 'no account bootstrapped' });
      }
      const created = createPairingNonce({ nowMs: now() });
      const expiresAt = now() + HOST_REGISTER_NONCE_TTL_MS;
      // hostId/label are claimed by the host when it scans + completes; the
      // surface-issued slot reserves the nonce until then.
      hostRegisterStore.putPending(created.nonce, expiresAt, now());
      deps.logger.info(
        { nonce: created.nonce.slice(0, 8) + '…' },
        'host add-daemon pairing nonce issued (surface-initiated)',
      );
      return reply.code(200).send({ nonce: created.nonce, expiresAt });
    }),
  );

  // ---- POST /api/auth/daemon/join/start ----
  // Add a computer or server (spec/10 § Host registration): one command a
  // person runs on the other machine. It carries, in the environment so no
  // process argument holds it, a single-use code, good for 15
  // minutes, that is the whole authorisation — no paste, no approve. Where the
  // machine fetches from depends on how it can reach this server: its public
  // address when it has one, else the relay (the server is then on a laptop, and
  // the machine registers and dials in through the relay, `10-auth.md` § Relay).
  app.post(
    '/api/auth/daemon/join/start',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    authed(deps.registry, async (req, reply) => {
      const publicUrl = (deps.joinHost?.publicUrl() ?? '').replace(/\/+$/, '');
      const version = deps.joinHost?.hostVersion() ?? null;
      if (!publicUrl && !deps.relay) {
        // NO FALLBACK: a command naming no address would fail on the other
        // machine with nothing to say why.
        return reply.code(409).send({
          error: 'no_address',
          message:
            'this server has no public address and no relay, so another machine has no way to reach it',
        });
      }
      if (version === null) {
        // A check that failed (GitHub's rate limit, no network) is a different
        // answer from "nothing is published", and one worth retrying.
        const problem = deps.joinHost?.releaseProblem() ?? null;
        if (problem !== null) {
          return reply.code(409).send({
            error: 'release_check_failed',
            message: `this server could not check for releases (${problem}); it tries again every few minutes`,
          });
        }
        return reply.code(409).send({
          error: 'nothing_published',
          message: 'no host build has been published yet, so there is no install command to give',
        });
      }
      const created = createPairingNonce({ nowMs: now() });
      const expiresAt = now() + HOST_JOIN_CODE_TTL_MS;
      // Before anything is waited for, as in `pair/start`.
      hostRegisterStore.putPending(created.nonce, expiresAt, now());
      joinProgress.open(created.nonce, expiresAt);
      // The relay-only command names the release the server itself serves host
      // builds from, whatever its channel: dev and stable are treated alike.
      const installer = publicUrl ? null : ((await deps.joinHost?.installer()) ?? null);
      if (!publicUrl && installer === null) {
        return reply.code(409).send({
          error: 'release_unknown',
          message: 'this server does not know which release it serves host builds from',
        });
      }
      deps.logger.info({ nonce: created.nonce.slice(0, 8) + '…' }, 'host join code issued');
      return reply.code(200).send({
        code: created.nonce,
        expiresAt,
        via: installer ? 'relay' : 'public',
        command: installer
          ? relayJoinCommand(
              installer,
              created.nonce,
              (deps.relay as { info(): PairingRelay }).info(),
            )
          : publicJoinCommand(publicUrl, created.nonce),
      });
    }),
  );

  // ---- POST /api/auth/daemon/join/status {code} ----
  // What the machine running the command has reported so far, for the surface
  // that showed it. A POST so the code is never in a URL, which request logs keep.
  app.post(
    '/api/auth/daemon/join/status',
    authed(deps.registry, async (req, reply) => {
      const code = (req.body as { code?: unknown } | undefined)?.code;
      if (typeof code !== 'string' || code.length === 0) {
        return reply.code(400).send({ error: 'code is required' });
      }
      const entry = joinProgress.get(code, now());
      if (entry === undefined) return reply.code(404).send({ error: 'unknown code' });
      return reply.code(200).send({
        stage: entry.expired ? 'expired' : entry.stage,
        ...(entry.bytes !== undefined ? { bytes: entry.bytes } : {}),
        ...(entry.total !== undefined ? { total: entry.total } : {}),
        ...(entry.hostId !== undefined ? { hostId: entry.hostId } : {}),
        ...(entry.name !== undefined ? { name: entry.name } : {}),
        ...(entry.message !== undefined ? { message: entry.message } : {}),
        expiresAt: entry.expiresAt,
      });
    }),
  );

  // A surface from before the code left the URL. It is told why, not "unknown code".
  app.get(
    '/api/auth/daemon/join/status',
    authed(deps.registry, async (_req, reply) =>
      reply.code(426).send({
        error: 'update_required',
        message: 'Update Patch on this device to follow the install',
      }),
    ),
  );

  // ---- POST /api/auth/daemon/join/progress ----
  // The installer on the new machine says where it has got to. Unauthenticated
  // like register/complete: the machine has no credential yet, and the code it
  // holds is what names the command it belongs to. A report for a code that was
  // never issued is refused, so this opens nothing.
  app.post(
    '/api/auth/daemon/join/progress',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = JoinProgressBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { code, ...rest } = parsed.data;
      const entry = joinProgress.get(code, now());
      if (entry === undefined)
        return reply.code(404).send({ error: 'unknown code', code: 'nonce_unknown' });
      // A code this server issued is this machine's credential until it has its
      // own: an install takes minutes, so its place in the relay tunnel is kept.
      signedIn(req.peer);
      joinProgress.report(code, rest);
      return reply.code(200).send({ ok: true });
    },
  );

  // ---- POST /api/auth/daemon/register/complete ----
  // The host scanned the QR shown by a linked surface (the ONLY way a
  // registration window is opened — see `daemon/pair/start`, authed-gated)
  // and POSTs its chosen { hostId, label } against that surface-issued nonce.
  // The host signs what it submits with its own key. The SERVER is the
  // credential authority: it MINTS the daemonKey with the account private key,
  // registers the host identity and answers THIS request with the credential.
  // Nothing keeps it for anyone to collect later.
  //
  // H1: there is NO self-issued registration nonce. A nonce only exists if an
  // authenticated linked surface created a pending slot at `daemon/pair/start`,
  // so an unknown/forged nonce (incl. anything an unauthenticated attacker could
  // mint themselves) is rejected here (400) and mints nothing.
  app.post(
    '/api/auth/daemon/register/complete',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const account = deps.registry.getAccount();
      if (!account) {
        return reply.code(400).send({ error: 'no account bootstrapped' });
      }
      const parsed = HostRegisterCompleteBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { signature, ...registration } = parsed.data;
      if (signature === undefined) {
        return reply.code(400).send({
          error:
            'this installer is older than the server: copy a fresh command from Add a computer or server. ' +
            'If that says the same, the server has not fetched its matching host build yet, so try again in a few minutes',
          code: 'installer_outdated',
        });
      }
      // Any number of hosts may register against one account (spec/01), so a
      // second host is ADDED, not refused. Re-registering an id that is
      // already live IS refused: silently supplanting a running host would
      // decommission it without anyone asking for that. Revoke it first.
      const existing = deps.registry.getDaemonKey(parsed.data.hostId);
      if (existing && existing.revoked !== true) {
        return reply
          .code(409)
          .send({ error: `a host is already registered as ${parsed.data.hostId}` });
      }
      if (deps.registry.getSurface(parsed.data.hostId) !== undefined) {
        return reply.code(409).send({ error: `${parsed.data.hostId} is not free to register as` });
      }
      if (!isValidEd25519PublicKey(parsed.data.publicKey)) {
        return reply.code(400).send({ error: 'invalid publicKey' });
      }
      // The machine redeeming the code proves it holds the key it registers.
      if (!verifyHostRegistration(registration, signature)) {
        return reply.code(400).send({ error: 'invalid host signature', code: 'bad_signature' });
      }
      // Validate the surface-issued slot BEFORE atomically taking it (so a
      // bad/expired/forged nonce never disturbs a legitimate window).
      const peek = hostRegisterStore.get(parsed.data.nonce, now());
      if (!peek) {
        // Never issued, or issued so long ago the slot is gone. The installer
        // reports this verbatim, so it names a cause rather than a status code.
        return reply.code(400).send({ error: 'unknown code', code: 'nonce_unknown' });
      }
      // A redeemed slot is kept so it is refused as used. Checked before expiry: "already used" is the truer answer for a code
      // that was used and has since also aged out.
      if (peek.used) {
        return reply.code(400).send({ error: 'code already used', code: 'nonce_used' });
      }
      if (peek.expiresAt <= now()) {
        return reply.code(400).send({ error: 'code expired', code: 'nonce_expired' });
      }
      // M3 TOCTOU: claim the code in the same synchronous step as the checks,
      // before the async mint. Concurrent completes race here; one wins.
      peek.used = true;

      const accountPrivateKey = deps.registry.getAccountPrivateKey();
      if (!accountPrivateKey) {
        throw new Error('account exists but no account private key is available');
      }
      const iat = Math.floor(now() / 1000);
      let daemonKey: string;
      try {
        daemonKey = await mintDaemonKey({
          userPrivateKey: accountPrivateKey,
          hostId: parsed.data.hostId,
          label: parsed.data.label,
          now: iat,
        });
      } catch (e) {
        // A failed mint must not burn the legitimate registration window.
        peek.used = false;
        throw e;
      }

      deps.registry.setDaemonKey({
        hostId: parsed.data.hostId,
        // The HOST's key, submitted with the code. (The daemonKey JWT itself
        // is signed by, and verified against, the ACCOUNT key — spec/10.)
        publicKey: parsed.data.publicKey,
        issuedAt: iat,
        reported: false,
      });
      await deps.hostRegistered?.(parsed.data.hostId);
      joinProgress.report(parsed.data.nonce, {
        stage: 'connected',
        hostId: parsed.data.hostId,
        name: parsed.data.label,
      });
      deps.logger.info({ hostId: parsed.data.hostId }, 'host registered');
      return reply.code(200).send({ daemonKey });
    },
  );

  const signInLabel = (id: string): string | undefined => {
    const request = signInStore.get(id, now());
    return request && askerName(request);
  };
  return { nonceStore, signInLabel };
}
