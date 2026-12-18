// File-backed account + surface + host registry.
//
// Persistence: a single JSON file at `<dataDir>/registry.json`, written
// atomically via temp + rename. fsync before rename so a crash mid-write
// doesn't leave partial data.
//
// Implements `RevocationStoreInterface` from @patch/auth so the server's
// auth gate can plug straight in.

import { parsePersisted } from './persisted-json.js';
import {
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  fsyncSync,
  openSync,
  closeSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  generateUserKeypair,
  SURFACE_KINDS,
  type RevocationStoreInterface,
  type UserKeypair,
} from '@patch/auth';
import { isDeviceSurfaceKind, type SurfaceKind } from '@patch/auth';
import { ManagerHomeError } from './manager-home-error.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';

const SurfaceRecord = z
  .object({
    surfaceId: z.string().min(1),
    surfaceKind: z.enum(SURFACE_KINDS),
    label: z.string(),
    issuedAt: z.number().int(),
    revoked: z.boolean().optional(),
    /**
     * The device's own fixed identity: the app-scoped Android id, the desktop
     * app's OS machine id, a browser's stored id. Pairing or signing in again on
     * the same device lands on this row instead of adding another.
     */
    deviceId: z.string().min(1).max(128).optional(),
    /** Epoch ms the device last connected or was heard from, to the hour. Absent: not since this was tracked. */
    lastSeenAt: z.number().int().optional(),
    /**
     * The push token Expo reported permanently dead for this surface, why, and
     * when. Registering that same token again is refused until the device mints
     * a new one; a new token clears this (spec/09 § Delivery failure).
     */
    pushDead: z.object({ token: z.string(), reason: z.string(), at: z.number().int() }).optional(),
  })
  .strict();
export type SurfaceRecord = z.infer<typeof SurfaceRecord>;

/** How long a registered host may go without ever reporting in before it is removed. */
export const UNREPORTED_HOST_TTL_MS = 24 * 60 * 60 * 1000;

/** How much earlier than a registration a key may be and still count as that registration's own. */
const SUPERSEDE_SLACK_SECONDS = 60;

const DaemonKeyRecord = z
  .object({
    hostId: z.string().min(1),
    publicKey: z.string().min(1),
    issuedAt: z.number().int(),
    revoked: z.boolean().optional(),
    /**
     * User-editable label for the host (spec/03 § Host events —
     * `host.rename` is surface → SERVER, because the server owns the registry
     * entry rather than the host). Absent until the host is renamed, in
     * which case `reportedName` stands.
     */
    hostName: z.string().min(1).optional(),
    /** The name the host last called itself, shown until it is renamed and while it is offline. */
    reportedName: z.string().min(1).optional(),
    /**
     * `false` from registration until the host first reports in (`host.host`),
     * then `true`. Absent on hosts registered before this was tracked, which
     * are treated as reported. An unreported host is not listed and is
     * removed once `UNREPORTED_HOST_TTL_MS` has passed.
     */
    reported: z.boolean().optional(),
  })
  .strict();
export type DaemonKeyRecord = z.infer<typeof DaemonKeyRecord>;

/**
 * The account record as persisted to the registry file. Includes the account
 * Ed25519 PRIVATE key — the server is the credential authority and mints every
 * surface/daemon credential with it. This key is server-internal: it is read
 * back only via `getAccountPrivateKey()` and is NEVER returned from
 * `getAccount()` (the public-safe view) nor serialised into any HTTP response.
 */
const StoredAccountRecord = z
  .object({
    accountId: z.string().min(1),
    userPublicKey: z.string().min(1),
    userPrivateKey: z.string().min(1),
    createdAt: z.number().int(),
  })
  .strict();
type StoredAccountRecord = z.infer<typeof StoredAccountRecord>;

/**
 * Public-safe account view. This is what `getAccount()` returns and what the
 * HTTP layer is allowed to serialise. It deliberately omits `userPrivateKey`.
 */
export interface AccountRecord {
  accountId: string;
  userPublicKey: string;
  createdAt: number;
}

/** Per-surface Expo push token (group 11). One token per surface. */
const PushTokenRecord = z
  .object({
    surfaceId: z.string().min(1),
    /**
     * Account that owns this surface (group 12 DX-4). Optional only for
     * back-compat with pre-fix registry files; new writes always set it.
     * `listPushTokens(accountId)` filters on this so multi-account
     * deployments (when they arrive) don't leak tokens across boundaries.
     */
    accountId: z.string().min(1).optional(),
    token: z.string().min(1),
    registeredAt: z.number().int(),
    /** The phone rings an agent's call natively from a data-only push (spec/09 § `patch_call`). */
    ringsNatively: z.boolean().optional(),
  })
  .strict();
export type PushTokenRecord = z.infer<typeof PushTokenRecord>;

// Configurable project-launch folders per account. The user manages this list
// in Settings; the new-chat folder picker offers it first (spec/04 § Folders).
const ProjectFoldersRecord = z
  .object({
    accountId: z.string().min(1),
    folders: z.array(z.string().min(1)),
    updatedAt: z.number().int(),
  })
  .strict();
export type ProjectFoldersRecord = z.infer<typeof ProjectFoldersRecord>;

/** One change of the Manager's home host (spec/06 § Changing home). */
const ManagerHandoverRecord = z
  .object({
    hostId: z.string().min(1),
    epoch: z.number().int().positive(),
    /** The next seq of each special thread, by chat id. */
    nextSeqs: z.record(z.string().min(1), z.number().int().nonnegative()),
    fromHostName: z.string().min(1),
    toHostName: z.string().min(1),
    message: z.string(),
    /** The Manager folder the move put back to the default; it was on the old home. */
    folderReset: z.string().min(1).optional(),
  })
  .strict();
export type ManagerHandoverRecord = z.infer<typeof ManagerHandoverRecord>;

const RegistryFile = z
  .object({
    version: z.literal(1),
    account: StoredAccountRecord.nullable(),
    surfaces: z.array(SurfaceRecord),
    /**
     * Every host registered against this account (spec/01 § "a relay for any
     * number of hosts"). One record per host, in registration order.
     */
    daemonKeys: z.array(DaemonKeyRecord),
    /**
     * The host running the Manager (spec/06 § Where special
     * threads run). The user chooses it; `null` until chosen, in which case
     * the first registered host holds it. It never moves by itself.
     */
    managerHostId: z.string().min(1).nullable(),
    /**
     * The last change of home, kept so a new home that was offline when it was
     * made is told when it attaches. It acts on each `epoch` once.
     */
    managerHandover: ManagerHandoverRecord.optional(),
    /** Group 11: Expo push tokens per surface. */
    pushTokens: z.array(PushTokenRecord).optional(),
    /** Configurable project-launch folders per account (Settings → Project folders). */
    projectFolders: z.array(ProjectFoldersRecord).optional(),
    /** Set once the rows made before devices had a fixed identity have been merged. */
    surfacesMerged: z.boolean().optional(),
  })
  .strict();
export type RegistryFile = z.infer<typeof RegistryFile>;

/** A surface offered a push token the server has already seen die. */
export class PushTokenDeadError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`push token is dead: ${reason}`);
    this.name = 'PushTokenDeadError';
    this.reason = reason;
  }
}

export class AccountConflictError extends Error {
  constructor() {
    super('account already bootstrapped');
    this.name = 'AccountConflictError';
  }
}

const EMPTY: RegistryFile = {
  version: 1,
  account: null,
  surfaces: [],
  daemonKeys: [],
  managerHostId: null,
};

export class Registry implements RevocationStoreInterface {
  private state: RegistryFile;
  private readonly path: string;
  /** Original `dataDir` arg from `load()` — used by other server subsystems
   * (e.g. the jobs store) that share the same data directory. */
  readonly dataDir: string;

  private constructor(path: string, dataDir: string, state: RegistryFile) {
    this.path = path;
    this.dataDir = dataDir;
    this.state = state;
  }

  static load(dataDir: string): Registry {
    const path = join(dataDir, 'registry.json');
    if (!existsSync(path)) {
      const r = new Registry(path, dataDir, structuredClone(EMPTY));
      r.flush();
      return r;
    }
    const raw = readFileSync(path, 'utf8');
    const rawObj: unknown = parsePersisted(raw);
    // Back-compat guard: accounts bootstrapped before the server became the
    // credential authority (spec/10-auth) persisted only the account PUBLIC
    // key. The current schema requires `userPrivateKey`, which the server
    // cannot derive from the public key — so a plain `RegistryFile.parse()`
    // just throws a raw ZodError and crash-loops. Detect that exact case and
    // fail with an actionable migration instruction instead.
    const acct = (rawObj as { account?: Record<string, unknown> } | null)?.account;
    if (
      acct &&
      typeof acct === 'object' &&
      typeof acct.userPublicKey === 'string' &&
      typeof acct.userPrivateKey !== 'string'
    ) {
      throw new Error(
        `registry.json at ${path} has a legacy account with no userPrivateKey ` +
          `(bootstrapped before the server became the credential authority). ` +
          `The server signs surface credentials with the account private key and ` +
          `cannot derive it from the public key. Migrate with:\n` +
          `  pnpm --filter @patch/server migrate:account-key --data-dir <dataDir> --key-file <account-private-key-file>\n` +
          `The supplied key must derive to userPublicKey ${acct.userPublicKey}.`,
      );
    }
    // Migration: the field was named `fcmTokens` when it held native FCM
    // device tokens (pre-Expo-push). There's no way to derive an Expo push
    // token from an old FCM one, and the surface re-registers on its next
    // launch anyway (`push.ts` calls the register endpoint on every boot), so
    // the old values are dead weight — strip the stale key rather than let
    // `RegistryFile.parse`'s `.strict()` schema reject the whole file over a
    // field it no longer knows.
    if (rawObj && typeof rawObj === 'object' && 'fcmTokens' in rawObj) {
      delete (rawObj as Record<string, unknown>)['fcmTokens'];
    }
    // Migration: a handover recorded before `nextSeqs` held
    // the Manager's next seq alone, as `nextSeq`.
    const handover = (rawObj as { managerHandover?: Record<string, unknown> } | null)
      ?.managerHandover;
    if (handover && typeof handover === 'object' && 'nextSeq' in handover) {
      handover['nextSeqs'] = { [SPECIAL_THREAD_IDS.manager]: handover['nextSeq'] };
      delete handover['nextSeq'];
    }
    const parsed = RegistryFile.parse(rawObj);
    const registry = new Registry(path, dataDir, parsed);
    registry.mergeDuplicateSurfaces();
    return registry;
  }

  /** Atomic write: temp + fsync + rename. */
  private flush(): void {
    const tmp = `${this.path}.tmp.${process.pid}.${Date.now()}`;
    // registry.json holds daemonKeys (the credential hosts authenticate
    // with) and the account private key. Owner-only. The mode goes on the tmp
    // file because rename() preserves it from there.
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600 });
    const fd = openSync(tmp, 'r');
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, this.path);
  }

  // --- account ---

  /**
   * Public-safe account view — never includes the private key. This is the
   * only account shape that may be serialised into an HTTP response.
   */
  getAccount(): AccountRecord | null {
    const a = this.state.account;
    if (!a) return null;
    return { accountId: a.accountId, userPublicKey: a.userPublicKey, createdAt: a.createdAt };
  }

  /**
   * Server-internal accessor for the account Ed25519 PRIVATE key. The server
   * is the credential authority and signs every surface/daemon credential with
   * it. NEVER serialise the return value into an HTTP response or log line.
   * Returns null if no account has been bootstrapped yet.
   */
  getAccountPrivateKey(): string | null {
    return this.state.account?.userPrivateKey ?? null;
  }

  /**
   * Bootstrap the singleton account. The SERVER is the credential authority:
   * it generates the account Ed25519 keypair itself and persists BOTH keys.
   * `accountId` is the public key. Throws `AccountConflictError` if an account
   * already exists (the route maps this to 409).
   *
   * `opts.keypair` is a test seam ONLY — production always lets the registry
   * generate a fresh keypair so the private key is born server-side and never
   * crosses a trust boundary.
   */
  bootstrapAccount(opts: { keypair?: UserKeypair; nowMs?: number } = {}): AccountRecord {
    if (this.state.account) {
      throw new AccountConflictError();
    }
    const keypair = opts.keypair ?? generateUserKeypair();
    const nowMs = opts.nowMs ?? Date.now();
    const record: StoredAccountRecord = {
      accountId: keypair.publicKey,
      userPublicKey: keypair.publicKey,
      userPrivateKey: keypair.privateKey,
      createdAt: nowMs,
    };
    this.state.account = record;
    this.flush();
    return { accountId: record.accountId, userPublicKey: record.userPublicKey, createdAt: nowMs };
  }

  // --- surfaces ---

  listSurfaces(): SurfaceRecord[] {
    return this.state.surfaces.slice();
  }

  getSurface(surfaceId: string): SurfaceRecord | undefined {
    return this.state.surfaces.find((s) => s.surfaceId === surfaceId);
  }

  /** How coarsely a device's last use is kept: an hour, so a heartbeat every few seconds is not a disk write. */
  static readonly LAST_SEEN_GRAIN_MS = 60 * 60 * 1000;

  /**
   * Note that a device was just heard from. Kept to the hour.
   *
   * Runs on every device heartbeat, so a write that fails (a full disk) is
   * RETURNED, not thrown, for the caller to log: when a device was last used
   * is not worth its connection, and thrown from a socket handler it took the
   * whole server down. The time is kept for this process either way. Every
   * real change to the registry (pairing, revoking, a host's key) still throws.
   */
  touchSurface(surfaceId: string, nowMs: number = Date.now()): Error | undefined {
    const idx = this.state.surfaces.findIndex((s) => s.surfaceId === surfaceId);
    const surface = this.state.surfaces[idx];
    if (surface === undefined) return undefined;
    if (
      surface.lastSeenAt !== undefined &&
      nowMs - surface.lastSeenAt < Registry.LAST_SEEN_GRAIN_MS
    ) {
      return undefined;
    }
    this.state.surfaces[idx] = { ...surface, lastSeenAt: nowMs };
    try {
      this.flush();
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
    return undefined;
  }

  /** The live row a device already has, by its fixed identity; revoked rows do not count. */
  surfaceIdForDevice(deviceId: string): string | undefined {
    return this.state.surfaces.find((s) => s.revoked !== true && s.deviceId === deviceId)
      ?.surfaceId;
  }

  /**
   * A surface states who it is (its fixed device id and its device name) every
   * time it connects. The row is updated in place. Any other live row holding
   * the same device id is the same device listed twice: the one connecting now
   * is kept and the others are revoked. Returns the ids revoked.
   */
  recordDevice(surfaceId: string, deviceId: string, name: string): string[] {
    const idx = this.state.surfaces.findIndex((s) => s.surfaceId === surfaceId);
    const surface = this.state.surfaces[idx];
    if (surface === undefined)
      throw new Error(`Registry.recordDevice: unknown surface ${surfaceId}`);
    const merged: string[] = [];
    this.state.surfaces.forEach((s, i) => {
      if (s.surfaceId === surfaceId || s.revoked === true || s.deviceId !== deviceId) return;
      this.state.surfaces[i] = { ...s, revoked: true };
      merged.push(s.surfaceId);
    });
    if (surface.deviceId !== deviceId || surface.label !== name || merged.length > 0) {
      this.state.surfaces[idx] = { ...surface, deviceId, label: name };
      this.flush();
    }
    return merged;
  }

  /**
   * Before devices had a fixed identity, every pairing or sign-in added a row,
   * so one device could appear many times under one name. Once, keep the newest
   * row of each name and kind and revoke the others (the device uses its latest
   * credential; the older ones were abandoned). Hardware that was set up by hand
   * (voice devices, screens) is left as it is.
   */
  private mergeDuplicateSurfaces(): void {
    if (this.state.surfacesMerged === true) return;
    const kept = new Map<string, number>();
    this.state.surfaces.forEach((s, i) => {
      if (s.revoked === true || s.deviceId !== undefined) return;
      if (isDeviceSurfaceKind(s.surfaceKind)) return;
      const key = `${s.surfaceKind}\u0000${s.label}`;
      const at = kept.get(key);
      if (at === undefined) {
        kept.set(key, i);
        return;
      }
      const prior = this.state.surfaces[at]!;
      const loser = s.issuedAt > prior.issuedAt ? at : i;
      if (loser === at) kept.set(key, i);
      this.state.surfaces[loser] = { ...this.state.surfaces[loser]!, revoked: true };
    });
    this.state.surfacesMerged = true;
    this.flush();
  }

  upsertSurface(input: {
    surfaceId: string;
    surfaceKind: SurfaceKind;
    label: string;
    issuedAt: number;
    deviceId?: string;
  }): SurfaceRecord {
    const existing = this.state.surfaces.findIndex((s) => s.surfaceId === input.surfaceId);
    const prior = this.state.surfaces[existing];
    const record: SurfaceRecord = {
      surfaceId: input.surfaceId,
      surfaceKind: input.surfaceKind,
      label: input.label,
      issuedAt: input.issuedAt,
      ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
      ...(prior?.lastSeenAt !== undefined ? { lastSeenAt: prior.lastSeenAt } : {}),
    };
    if (existing >= 0) {
      this.state.surfaces[existing] = record;
    } else {
      this.state.surfaces.push(record);
    }
    this.flush();
    return record;
  }

  // --- host keys (one record per registered host) ---

  /** The record for one host, or null if that host is not registered. */
  getDaemonKey(hostId: string): DaemonKeyRecord | null {
    return this.state.daemonKeys.find((d) => d.hostId === hostId) ?? null;
  }

  /**
   * Was a host key minted (`iat`, unix seconds) before this host's current
   * registration? Pairing a host again replaces its record but a daemonKey
   * carries only the host's id and never expires, so without this an old key
   * — one that was revoked, or stolen — would work again the moment the host
   * re-registered under the same id.
   */
  isDaemonKeySuperseded(hostId: string, iat: number): boolean {
    const rec = this.getDaemonKey(hostId);
    if (rec === null) return false;
    // `issuedAt` is unix seconds, but records written by `mint-daemon-key` hold
    // milliseconds; nothing in seconds reaches 1e11 for thousands of years.
    const registeredAt = rec.issuedAt > 1e11 ? Math.floor(rec.issuedAt / 1000) : rec.issuedAt;
    // A minute of slack: a key minted and recorded together can straddle a second.
    return iat + SUPERSEDE_SLACK_SECONDS < registeredAt;
  }

  /** Every host's record, in registration order (revoked ones included). */
  listDaemonKeys(): DaemonKeyRecord[] {
    return this.state.daemonKeys.slice();
  }

  /**
   * Register a host, or replace its record on re-pair. Keyed by `hostId`,
   * so a second host ADDS a record rather than overwriting the first — the
   * account is a relay for any number of hosts (spec/01).
   */
  setDaemonKey(record: DaemonKeyRecord): void {
    const idx = this.state.daemonKeys.findIndex((d) => d.hostId === record.hostId);
    // A re-pair must not silently discard the host's user-editable name.
    const keptName = idx >= 0 ? this.state.daemonKeys[idx]?.hostName : undefined;
    const keptReportedName = idx >= 0 ? this.state.daemonKeys[idx]?.reportedName : undefined;
    // A host that has already reported stays reported through a re-pair.
    const prior = idx >= 0 ? this.state.daemonKeys[idx] : undefined;
    const wasReported = prior !== undefined && prior.reported !== false && prior.revoked !== true;
    const merged: DaemonKeyRecord = {
      ...record,
      ...(record.hostName === undefined && keptName !== undefined ? { hostName: keptName } : {}),
      ...(record.reportedName === undefined && keptReportedName !== undefined
        ? { reportedName: keptReportedName }
        : {}),
      ...(wasReported && record.reported === false ? { reported: true } : {}),
    };
    if (idx >= 0) this.state.daemonKeys[idx] = merged;
    else this.state.daemonKeys.push(merged);
    this.flush();
  }

  /**
   * Set a host's user-editable label (spec/03 `host.rename`). Throws when
   * the host is not registered or the name is empty — the offending value is
   * named rather than silently defaulted.
   */
  setHostName(hostId: string, hostName: string): void {
    if (hostName.trim().length === 0) {
      throw new Error(`Registry.setHostName: empty hostName for hostId ${hostId}`);
    }
    const idx = this.state.daemonKeys.findIndex((d) => d.hostId === hostId);
    if (idx < 0) throw new Error(`Registry.setHostName: no host registered as ${hostId}`);
    const rec = this.state.daemonKeys[idx] as DaemonKeyRecord;
    this.state.daemonKeys[idx] = { ...rec, hostName: hostName.trim() };
    this.flush();
  }

  /** The host's label: the one it was renamed to, else the name it last reported. */
  hostName(hostId: string): string | undefined {
    const rec = this.getDaemonKey(hostId);
    return rec?.hostName ?? rec?.reportedName;
  }

  /** How the server names a host in words: its label, or its id while it has none. */
  hostLabel(hostId: string): string {
    return this.hostName(hostId) ?? hostId;
  }

  /**
   * The host running the Manager (spec/06). Defaults to the first registered
   * host so exactly one host holds it as soon as one exists.
   */
  managerHostId(): string | null {
    const explicit = this.state.managerHostId;
    if (explicit !== null && this.isRegisteredHost(explicit)) return explicit;
    return this.registeredHostIds()[0] ?? null;
  }

  /** Make one host the one running the Manager. Throws if unregistered. */
  setManagerHostId(hostId: string): void {
    if (!this.isRegisteredHost(hostId)) {
      throw new Error(`Registry.setManagerHostId: no host registered as ${hostId}`);
    }
    this.state.managerHostId = hostId;
    this.flush();
  }

  /** The last change of home, if there has been one. */
  managerHandover(): ManagerHandoverRecord | null {
    return this.state.managerHandover ?? null;
  }

  /**
   * The user moves the Manager's home: record the host and the handover the new
   * home is to act on, numbered after the previous change.
   */
  changeManagerHome(
    hostId: string,
    handover: Omit<ManagerHandoverRecord, 'hostId' | 'epoch'>,
  ): ManagerHandoverRecord {
    this.setManagerHostId(hostId);
    const record: ManagerHandoverRecord = {
      hostId,
      epoch: (this.state.managerHandover?.epoch ?? 0) + 1,
      ...handover,
    };
    this.state.managerHandover = record;
    this.flush();
    return record;
  }

  /**
   * Every host registered against this account, in registration order
   * (spec/03 § Host events — a host-addressed frame names one of these).
   */
  registeredHostIds(): string[] {
    return this.state.daemonKeys.filter((d) => d.revoked !== true).map((d) => d.hostId);
  }

  /** Every registered host with the name it goes by, for resolving what a person typed. */
  namedHosts(): { hostId: string; hostName: string | null }[] {
    return this.registeredHostIds().map((hostId) => ({
      hostId,
      hostName: this.hostName(hostId) ?? null,
    }));
  }

  /**
   * Hosts that may appear in a host list: registered, and either reported in
   * at least once or not tracked (registered before `reported` existed).
   * A host that paired but never reported has no name to show.
   */
  listedHostIds(): string[] {
    return this.state.daemonKeys
      .filter((d) => d.revoked !== true && d.reported !== false)
      .map((d) => d.hostId);
  }

  /** Record that `hostId` has reported in under `name`, so it is listed and named while offline. */
  markHostReported(hostId: string, name: string): void {
    const idx = this.state.daemonKeys.findIndex((d) => d.hostId === hostId);
    const rec = this.state.daemonKeys[idx];
    if (!rec || rec.revoked === true) return;
    if (rec.reported !== false && rec.reportedName === name) return;
    this.state.daemonKeys[idx] = { ...rec, reported: true, reportedName: name };
    this.flush();
  }

  /**
   * Remove hosts that registered more than `ttlMs` ago and never reported in.
   * Returns the ids removed. They become revoked tombstones, as `removeHost`.
   */
  expireUnreportedHosts(nowMs: number, ttlMs: number): string[] {
    const expired = this.state.daemonKeys.filter(
      (d) => d.revoked !== true && d.reported === false && nowMs - d.issuedAt * 1000 > ttlMs,
    );
    if (expired.length === 0) return [];
    for (const rec of expired) {
      const idx = this.state.daemonKeys.indexOf(rec);
      this.state.daemonKeys[idx] = { ...rec, revoked: true };
      if (this.state.managerHostId === rec.hostId) this.state.managerHostId = null;
    }
    this.flush();
    return expired.map((d) => d.hostId);
  }

  /**
   * Is `hostId` a host this account has registered?
   *
   * The gate for every host-addressed ingress. A frame naming an unregistered
   * host is REFUSED naming the offending id — never relayed to whichever
   * host happens to be attached (spec/03 § Host events). With one host
   * online that difference is invisible; with two it silently runs the work on
   * the wrong filesystem, which is why the check lives at the ingress rather
   * than at the routing layer.
   */
  isRegisteredHost(hostId: string): boolean {
    return this.registeredHostIds().includes(hostId);
  }

  /**
   * Take a host off the account (Settings → Hosts → "Remove this host").
   *
   * The record is kept as a REVOKED tombstone rather than deleted: an unknown
   * hostId's hello is merely refused, whereas a revoked one is told
   * `auth.revoked` and wipes its key — so the host learns it was removed
   * instead of retrying forever. It drops out of `registeredHostIds()` (and
   * so out of every roster and the host-addressing gate) at once. Pairing the
   * host again replaces the tombstone (`setDaemonKey`).
   *
   * The Manager never moves by itself (spec/06 § Changing home): the home host
   * is refused while another host remains, so the user picks the new home and
   * sees the handover first. The last host can go; the account then has no
   * home until a host is paired again.
   *
   * Throws naming the id when it is not a registered host.
   */
  removeHost(hostId: string): void {
    if (!this.isRegisteredHost(hostId)) {
      throw new Error(`Registry.removeHost: no host registered as ${hostId}`);
    }
    this.refuseRemovingHome(hostId);
    const idx = this.state.daemonKeys.findIndex((d) => d.hostId === hostId);
    const rec = this.state.daemonKeys[idx] as DaemonKeyRecord;
    this.state.daemonKeys[idx] = { ...rec, revoked: true };
    if (this.state.managerHostId === hostId) this.state.managerHostId = null;
    this.flush();
  }

  /** Throws `ManagerHomeError('is_home')` when removing `hostId` would move the Manager. */
  private refuseRemovingHome(hostId: string): void {
    if (this.managerHostId() !== hostId) return;
    if (this.registeredHostIds().length <= 1) return;
    const name = this.hostLabel(hostId);
    throw new ManagerHomeError(
      'is_home',
      `${name} is the Manager's home. Choose a new home in Settings → Manager ` +
        `(or \`patch manager home --set <host>\`) before removing it.`,
    );
  }

  // --- revocation (RevocationStoreInterface) ---

  revoke(id: string): void {
    if (!id || typeof id !== 'string') {
      throw new Error('Registry.revoke: id required');
    }
    const idx = this.state.surfaces.findIndex((s) => s.surfaceId === id);
    if (idx >= 0) {
      const surface = this.state.surfaces[idx];
      // idx >= 0 comes straight from findIndex on this same array with no
      // intervening await, so surfaces[idx] is always defined here —
      // unreachable via the public API; defensive-only against a future
      // refactor that adds concurrency to this method.
      /* v8 ignore next */
      if (!surface) throw new Error('Registry.revoke: lost surface mid-update');
      this.state.surfaces[idx] = { ...surface, revoked: true };
      this.removePushTokenForSurface(id);
      this.flush();
      return;
    }
    const dIdx = this.state.daemonKeys.findIndex((d) => d.hostId === id);
    if (dIdx >= 0) {
      if (this.isRegisteredHost(id)) this.refuseRemovingHome(id);
      const rec = this.state.daemonKeys[dIdx] as DaemonKeyRecord;
      this.state.daemonKeys[dIdx] = { ...rec, revoked: true };
      this.flush();
      return;
    }
    throw new Error(`Registry.revoke: no surface or host with id=${id}`);
  }

  isRevoked(id: string): boolean {
    const surface = this.state.surfaces.find((s) => s.surfaceId === id);
    if (surface) return surface.revoked === true;
    const daemon = this.state.daemonKeys.find((d) => d.hostId === id);
    if (daemon) return daemon.revoked === true;
    // Unknown id: not revoked, but also not authoritative — caller should
    // pair this with a "do we know this id at all?" check via getSurface.
    return false;
  }

  // --- Expo push tokens (group 11) ---

  /** Register or refresh an Expo push token for a surface. */
  registerPushToken(input: {
    surfaceId: string;
    /** Owning account (group 12 DX-4). Required for new writes. */
    accountId: string;
    token: string;
    registeredAt: number;
    /** Minted after deleting the native token: Expo keeps the token string, so the dead mark cannot be told apart by it. */
    fresh?: boolean;
    /** The phone rings an agent's call natively from a data-only push. */
    ringsNatively?: boolean;
  }): PushTokenRecord {
    const surfaceIdx = this.state.surfaces.findIndex((s) => s.surfaceId === input.surfaceId);
    const surface = this.state.surfaces[surfaceIdx];
    if (surface?.pushDead) {
      if (surface.pushDead.token === input.token && input.fresh !== true) {
        throw new PushTokenDeadError(surface.pushDead.reason);
      }
      const { pushDead: _cleared, ...alive } = surface;
      this.state.surfaces[surfaceIdx] = alive;
    }
    const tokens = this.state.pushTokens ?? [];
    const existing = tokens.findIndex((t) => t.surfaceId === input.surfaceId);
    const record: PushTokenRecord = {
      surfaceId: input.surfaceId,
      accountId: input.accountId,
      token: input.token,
      registeredAt: input.registeredAt,
      ...(input.ringsNatively === true ? { ringsNatively: true } : {}),
    };
    if (existing >= 0) {
      tokens[existing] = record;
    } else {
      tokens.push(record);
    }
    this.state.pushTokens = tokens;
    this.flush();
    return record;
  }

  /**
   * Expo reported these tokens permanently dead (spec/09 § Delivery failure):
   * drop them so they are never pushed again, and mark each owning surface as
   * unable to receive push so the token is refused if the device offers it back.
   * Returns the count removed.
   */
  markPushDead(dead: { token: string; reason: string }[], atMs: number): number {
    if (dead.length === 0) return 0;
    const reasons = new Map(dead.map((d) => [d.token, d.reason]));
    const current = this.state.pushTokens ?? [];
    const gone = current.filter((t) => reasons.has(t.token));
    if (gone.length === 0) return 0;
    this.state.pushTokens = current.filter((t) => !reasons.has(t.token));
    for (const t of gone) {
      const idx = this.state.surfaces.findIndex((s) => s.surfaceId === t.surfaceId);
      const surface = this.state.surfaces[idx];
      if (!surface) continue;
      this.state.surfaces[idx] = {
        ...surface,
        pushDead: { token: t.token, reason: reasons.get(t.token)!, at: atMs },
      };
    }
    this.flush();
    return gone.length;
  }

  /** Forget the push token a surface registered (its owner turned notifications off on that device). */
  removePushTokenForSurface(surfaceId: string): boolean {
    const current = this.state.pushTokens ?? [];
    const kept = current.filter((t) => t.surfaceId !== surfaceId);
    if (kept.length === current.length) return false;
    this.state.pushTokens = kept;
    this.flush();
    return true;
  }

  /**
   * List Expo push tokens for an account. Excludes revoked surfaces.
   *
   * Group 12 (DX-4): properly scopes by `accountId`. Pre-fix records without
   * an `accountId` field are included only for the bootstrapped account
   * (the singleton-account assumption holds for upgrade paths). Multi-account
   * deployments will always write `accountId` going forward.
   */
  listPushTokens(accountId: string): string[] {
    // A phone re-paired as a new surface holds the same token under two ids; it
    // must be pushed once, not twice.
    return [...new Set(this.listPushTokenRecords(accountId).map((t) => t.token))];
  }

  /** The same live tokens as `listPushTokens`, with the surface each belongs to. */
  listPushTokenRecords(
    accountId: string,
  ): { surfaceId: string; token: string; ringsNatively?: boolean }[] {
    const tokens = this.state.pushTokens ?? [];
    const revoked = new Set(this.state.surfaces.filter((s) => s.revoked).map((s) => s.surfaceId));
    const singletonAccountId = this.state.account?.accountId;
    return tokens
      .filter((t) => !revoked.has(t.surfaceId))
      .filter((t) => {
        if (t.accountId) return t.accountId === accountId;
        // Legacy record (no accountId): attribute to the singleton account.
        return singletonAccountId === accountId;
      })
      .map((t) => ({
        surfaceId: t.surfaceId,
        token: t.token,
        ...(t.ringsNatively === true ? { ringsNatively: true } : {}),
      }));
  }

  // --- Project-launch folders (Settings → Project folders) ---

  /** The account's configured launch folders, or [] when none set. */
  getProjectFolders(accountId: string): string[] {
    const recs = this.state.projectFolders ?? [];
    return recs.find((r) => r.accountId === accountId)?.folders ?? [];
  }

  /** Replace the account's launch-folder list. Trims, drops blanks + dupes. */
  setProjectFolders(accountId: string, folders: string[], nowMs: number): void {
    const cleaned: string[] = [];
    for (const f of folders) {
      const t = f.trim();
      if (t !== '' && !cleaned.includes(t)) cleaned.push(t);
    }
    const recs = this.state.projectFolders ?? [];
    const existing = recs.findIndex((r) => r.accountId === accountId);
    const record: ProjectFoldersRecord = { accountId, folders: cleaned, updatedAt: nowMs };
    if (existing >= 0) {
      recs[existing] = record;
    } else {
      recs.push(record);
    }
    this.state.projectFolders = recs;
    this.flush();
  }

  /** Test-only snapshot. */
  snapshot(): RegistryFile {
    return structuredClone(this.state);
  }
}
