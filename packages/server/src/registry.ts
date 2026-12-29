// File-backed account + surface + host registry.
//
// Persistence: a single JSON file at `<dataDir>/registry.json`, written
// atomically via temp + rename. fsync before rename so a crash mid-write
// doesn't leave partial data.
//
// Holds what `@patch/auth` checks credentials against, so the server's
// auth gate can plug straight in.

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
import { writeJsonDurable } from './account-data.js';
import { isLocalSurfaceId, newLocalAdminToken } from './local-admin.js';
import type { SealedStore } from './sealed-store.js';
import {
  ACCOUNT_SIGNING_KEY,
  KEYS_REPLACED_AT,
  LOCAL_ADMIN_TOKEN,
  openServerSecrets,
} from './server-secrets.js';
import { generateUserKeypair, SURFACE_KINDS, type UserKeypair } from '@patch/auth';
import { isDeviceSurfaceKind, type SurfaceKind } from '@patch/auth';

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

/** How long after its issue a credential may bind a key to a surface that has none on record. */
export const KEY_BINDING_WINDOW_SECONDS = 24 * 60 * 60;

/** How long after the upgrade sign-ins from before it may still bind their key. */
export const KEY_BINDING_GRACE_SECONDS = 30 * 24 * 60 * 60;

/**
 * Which of a surface's sign-ins still count, and the key it proved, are kept in
 * their own files, not the registry: an older server reads the registry
 * strictly, and an installer may roll back to one. The grace file holds when the
 * grace ends, and its presence says the credentials file must be there too.
 */
export const KEY_BINDING_GRACE_FILE = 'key-binding-grace';
export const SURFACE_CREDENTIALS_FILE = 'surface-credentials.json';
/** The surfaces that must prove their device key, by id. */
export const PROVING_SURFACES_FILE = 'proving-surfaces.json';
/** Present once `recordTerminals` has run. */
export const TERMINALS_RECORDED_FILE = 'terminals-recorded';

const SurfaceCredentials = z
  .object({
    /**
     * Unix seconds of the device's latest pairing. A credential issued before it
     * belongs to an earlier pairing and is dead. Absent on a surface paired
     * before this was kept: every credential of it stands until it pairs again.
     */
    credentialsFrom: z.number().int().optional(),
    /**
     * The device key this surface has proved it holds (by renewing, or by binding
     * it). Once set, no other key renews or binds it until it pairs again.
     */
    devicePublicKey: z.string().min(1).optional(),
  })
  .strict();
export type SurfaceCredentials = z.infer<typeof SurfaceCredentials>;

const SurfaceCredentialsFile = z
  .object({ version: z.literal(1), surfaces: z.record(z.string(), SurfaceCredentials) })
  .strict();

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
 * The account record as persisted to the registry file. The account's private
 * key is in the sealed store (server-secrets.ts). `userPrivateKey` is the plain
 * copy a build from before the sealed store wrote and still needs in order to
 * start on this folder: it is carried through every rewrite and never read
 * here, until `removePlainServerSecrets` takes it out.
 */
const StoredAccountRecord = z
  .object({
    accountId: z.string().min(1),
    userPublicKey: z.string().min(1),
    userPrivateKey: z.string().min(1).optional(),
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
    /** Account that owns this surface; `listPushTokens(accountId)` filters on it so tokens never cross accounts. */
    accountId: z.string().min(1),
    token: z.string().min(1),
    registeredAt: z.number().int(),
    /** The phone rings an agent's call natively from a data-only push (spec/09 § `patch_call`). */
    ringsNatively: z.boolean().optional(),
    /** The phone rings a timer natively, until it is stopped, from a data-only push (spec/16 § Timers and alarms). */
    ringsTimers: z.boolean().optional(),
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
};

export class Registry {
  private state: RegistryFile;
  private readonly path: string;
  /** Original `dataDir` arg from `load()` — used by other server subsystems
   * (e.g. the jobs store) that share the same data directory. */
  readonly dataDir: string;
  private accountPrivateKey: string | null;
  private keyBindingGraceUntil = 0;
  private credentials = new Map<string, SurfaceCredentials>();
  /** The surfaces whose app has proved its device key on a socket, and so always must. */
  private proving: ReadonlySet<string> = new Set();
  /** Told of a surface the first time it proves its key: a socket of its opened before then may be a copy's. */
  onHeldToKey?: (surfaceId: string) => void;
  private frozen = false;

  private constructor(
    path: string,
    dataDir: string,
    state: RegistryFile,
    private readonly secrets: SealedStore,
  ) {
    this.path = path;
    this.dataDir = dataDir;
    this.state = state;
    this.accountPrivateKey = state.account ? (secrets.get(ACCOUNT_SIGNING_KEY) ?? null) : null;
  }

  static load(dataDir: string, secrets: SealedStore = openServerSecrets(dataDir)): Registry {
    const path = join(dataDir, 'registry.json');
    if (!existsSync(path)) {
      const r = new Registry(path, dataDir, structuredClone(EMPTY), secrets);
      r.flush();
      r.recordTerminals();
      r.openSurfaceCredentials(Math.floor(Date.now() / 1000));
      return r;
    }
    const raw = readFileSync(path, 'utf8');
    // The Manager's home used to be recorded here; it is the chat row's host now.
    const { managerHostId: _home, managerHandover: _handover, ...kept } = JSON.parse(raw);
    const parsed = RegistryFile.parse(kept);
    const registry = new Registry(path, dataDir, parsed, secrets);
    registry.mergeDuplicateSurfaces();
    registry.recordTerminals();
    registry.openSurfaceCredentials(Math.floor(Date.now() / 1000));
    return registry;
  }

  /**
   * The first start with these files writes them: a server that already has
   * sign-ins gives them the grace to bind their key, a new one has none to give.
   * From then on a credentials file that is missing or unreadable stops the
   * server, since starting without it would let ended sign-ins work again.
   */
  private openSurfaceCredentials(nowSec: number): void {
    const graceFile = join(this.dataDir, KEY_BINDING_GRACE_FILE);
    const file = join(this.dataDir, SURFACE_CREDENTIALS_FILE);
    if (!existsSync(graceFile)) {
      // Credentials first: stopped between the two, the next start is still the first.
      if (!existsSync(file)) writeJsonDurable(file, { version: 1, surfaces: {} });
      const until = this.state.surfaces.length > 0 ? nowSec + KEY_BINDING_GRACE_SECONDS : 0;
      writeJsonDurable(graceFile, until);
    }
    const until = Number(readFileSync(graceFile, 'utf8'));
    if (!Number.isInteger(until)) throw new Error(`${graceFile} does not hold a time`);
    this.keyBindingGraceUntil = until;
    if (!existsSync(file)) {
      throw new Error(
        `${file} is missing: it says which sign-ins still count. Restore it from a backup of the data folder.`,
      );
    }
    const { surfaces } = SurfaceCredentialsFile.parse(JSON.parse(readFileSync(file, 'utf8')));
    this.credentials = new Map(Object.entries(surfaces));
    const proving = join(this.dataDir, PROVING_SURFACES_FILE);
    // Absent until the first app proves its key.
    if (existsSync(proving)) {
      this.proving = new Set(z.array(z.string()).parse(JSON.parse(readFileSync(proving, 'utf8'))));
    }
  }

  /** Written before it takes effect, so a write that fails changes nothing. */
  private setSurfaceCredentials(surfaceId: string, held: SurfaceCredentials): void {
    const next = new Map(this.credentials).set(surfaceId, held);
    writeJsonDurable(join(this.dataDir, SURFACE_CREDENTIALS_FILE), {
      version: 1,
      surfaces: Object.fromEntries(next),
    });
    this.credentials = next;
  }

  getSurfaceCredentials(surfaceId: string): SurfaceCredentials | undefined {
    return this.credentials.get(surfaceId);
  }

  /** Atomic write: temp + fsync + rename. */
  private flush(): void {
    const tmp = `${this.path}.tmp.${process.pid}.${Date.now()}`;
    // registry.json holds daemonKeys (the credential hosts authenticate
    // with). Owner-only. The mode goes on the tmp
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
    return this.accountPrivateKey;
  }

  /**
   * Signs with the account key, then records who it was for. A recovery while it was signing has replaced the
   * key: that throws, so nothing asked for before one is added to the account after it.
   */
  async signFor<T>(
    sign: (accountPrivateKey: string) => Promise<T>,
    record: (signed: T) => void,
  ): Promise<T> {
    const key = this.getAccountPrivateKey();
    if (key === null) throw new Error('there is no account key to sign with');
    const signed = await sign(key);
    if (this.getAccountPrivateKey() !== key) {
      throw new Error('the account was recovered while this was being signed');
    }
    record(signed);
    return signed;
  }

  /**
   * Bootstrap the singleton account. The SERVER is the credential authority:
   * it generates the account Ed25519 keypair itself; the private key goes to
   * the sealed store before the account is recorded.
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
    const { publicKey, privateKey } = opts.keypair ?? generateUserKeypair();
    const createdAt = opts.nowMs ?? Date.now();
    const record = { accountId: publicKey, userPublicKey: publicKey, createdAt };
    this.useAccountKey(record, privateKey);
    return { ...record };
  }

  /**
   * Sign for the account with a new key, and make the local secret anew in the same step: nothing the old
   * ones signed or opened, or would from now on, is accepted.
   * The account keeps its id. An older build's plain copy of the key follows, or it would not start on this folder.
   */
  replaceKeys(): void {
    const { account } = this.state;
    if (!account) throw new Error('there is no account whose key could be replaced');
    const { publicKey, privateKey } = generateUserKeypair();
    this.useAccountKey(
      {
        ...account,
        userPublicKey: publicKey,
        ...(account.userPrivateKey === undefined ? {} : { userPrivateKey: privateKey }),
      },
      privateKey,
      { [LOCAL_ADMIN_TOKEN]: newLocalAdminToken(), [KEYS_REPLACED_AT]: String(Date.now()) },
    );
  }

  /** When `replaceKeys` last ran, in ms; 0 when it never has. */
  keysReplacedAt(): number {
    return Number(this.secrets.get(KEYS_REPLACED_AT) ?? 0);
  }

  private useAccountKey(
    record: StoredAccountRecord,
    privateKey: string,
    alongside: Record<string, string> = {},
  ): void {
    this.secrets.set({ [ACCOUNT_SIGNING_KEY]: privateKey, ...alongside });
    this.accountPrivateKey = privateKey;
    this.state.account = record;
    this.flush();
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

  /**
   * The rows a device id belongs to: the live ones holding it. A local credential
   * (spec/10 § Local credentials) is not a device, so it never counts.
   */
  private holdersOf(deviceId: string): SurfaceRecord[] {
    return this.state.surfaces.filter(
      (s) => s.revoked !== true && s.deviceId === deviceId && !isLocalSurfaceId(s.surfaceId),
    );
  }

  /**
   * The row a device pairing again lands on. The id is only its word, so the row
   * is its own only when it pairs with the key that row has proved.
   */
  surfaceIdForDevice(deviceId: string, devicePublicKey: string): string | undefined {
    return this.holdersOf(deviceId).find(
      (s) => this.getSurfaceCredentials(s.surfaceId)?.devicePublicKey === devicePublicKey,
    )?.surfaceId;
  }

  /**
   * A surface states who it is (its fixed device id and its device name) every
   * time it connects. The id is only its word, so it is taken when no live row
   * holds it, and signs nobody out. A local credential (`local-*`, spec/10 §
   * Local credentials) is not a device: it runs wherever its tool does, so its
   * row is left as it is. Returns another row that holds the id, if one does.
   */
  recordDevice(surfaceId: string, deviceId: string, name: string): string | undefined {
    const idx = this.state.surfaces.findIndex((s) => s.surfaceId === surfaceId);
    const surface = this.state.surfaces[idx];
    if (surface === undefined)
      throw new Error(`Registry.recordDevice: unknown surface ${surfaceId}`);
    if (isLocalSurfaceId(surfaceId)) return undefined;
    const holders = this.holdersOf(deviceId);
    const takesId = holders.length === 0;
    if (takesId || surface.label !== name) {
      this.state.surfaces[idx] = { ...surface, ...(takesId ? { deviceId } : {}), label: name };
      this.flush();
    }
    return holders.find((s) => s.surfaceId !== surfaceId)?.surfaceId;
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

  /**
   * A terminal that signed in by approval may be on record as a web app, from a server that did not
   * keep what was asking. It is known by its fixed name, or by its device id: its identity key,
   * which no browser's or computer's id looks like. A connection says both of itself, so they are
   * read once, at the first start of a server that keeps what was asking, and never again.
   */
  private recordTerminals(): void {
    const done = join(this.dataDir, TERMINALS_RECORDED_FILE);
    if (existsSync(done)) return;
    const mistaken = (s: SurfaceRecord): boolean =>
      s.surfaceKind === 'web' &&
      !isLocalSurfaceId(s.surfaceId) &&
      (s.label === 'patch-cli' || /^[\w-]{43}$/.test(s.deviceId ?? ''));
    this.state.surfaces = this.state.surfaces.map((s) =>
      mistaken(s) ? { ...s, surfaceKind: 'terminal' } : s,
    );
    this.flush();
    writeJsonDurable(done, true);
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

  /**
   * A device has just paired or signed in (`issuedAt` is its new credential's).
   * On a row it already had, every credential from before is dead and the key
   * it proved is forgotten. `devicePublicKey` is the new pairing's, passed only
   * by a client that keeps it: no other key then binds this surface. A device id
   * another row holds stays with that row, and this one has none.
   */
  pairSurface(
    input: Parameters<Registry['upsertSurface']>[0] & { devicePublicKey?: string },
  ): SurfaceRecord {
    const { devicePublicKey, deviceId, ...surface } = input;
    const holders = deviceId === undefined ? [] : this.holdersOf(deviceId);
    const takesId =
      deviceId !== undefined &&
      (holders.length === 0 || holders.some((s) => s.surfaceId === surface.surfaceId));
    // Before the row: stopped between the two, the older sign-ins are already dead.
    this.setSurfaceCredentials(surface.surfaceId, {
      credentialsFrom: surface.issuedAt,
      ...(devicePublicKey !== undefined ? { devicePublicKey } : {}),
    });
    // The app that paired may be older than the one that proved the last key.
    if (this.proving.has(surface.surfaceId)) {
      this.setProving([...this.proving].filter((id) => id !== surface.surfaceId));
    }
    return this.upsertSurface({ ...surface, ...(takesId ? { deviceId } : {}) });
  }

  /**
   * Why the server does not stand behind a correctly signed surface credential,
   * or null when it does: it must be the credential of a row that exists, is
   * not revoked, and has not been paired again since it was issued.
   */
  surfaceCredentialRefusal(claims: {
    surface_id: string;
    iat: number;
  }): 'unknown' | 'revoked' | 'superseded' | null {
    const row = this.getSurface(claims.surface_id);
    if (!row) return 'unknown';
    if (row.revoked === true) return 'revoked';
    const from = this.getSurfaceCredentials(claims.surface_id)?.credentialsFrom;
    if (from !== undefined && claims.iat < from) return 'superseded';
    return null;
  }

  /** What kind of surface a credential is for. Its row says; one with no row is refused, whatever it claims. */
  surfaceKindOf(claims: { surface_id: string; surface_kind: SurfaceKind }): SurfaceKind {
    return this.getSurface(claims.surface_id)?.surfaceKind ?? claims.surface_kind;
  }

  /** Whether `publicKey` may renew this surface: it has proved no other. */
  surfaceKeyAllows(surfaceId: string, publicKey: string): boolean {
    const proved = this.getSurfaceCredentials(surfaceId)?.devicePublicKey;
    return proved === undefined || proved === publicKey;
  }

  /**
   * Whether a live credential may bind `publicKey`. The key on record always
   * may. A surface with none takes one only from a fresh credential (or during
   * the upgrade's grace), so an old copy of a credential cannot make itself
   * renewable with a key of its own. Hardware set up before the grace ended may
   * still show its first key at any time: it may have been off since.
   */
  surfaceBindAllows(
    claims: { surfaceId: string; issuedAt: number },
    publicKey: string,
    nowSec: number,
  ): boolean {
    const row = this.getSurface(claims.surfaceId);
    if (!row) return false;
    const proved = this.getSurfaceCredentials(claims.surfaceId)?.devicePublicKey;
    if (proved !== undefined) return proved === publicKey;
    const judgedAt = isDeviceSurfaceKind(row.surfaceKind) ? claims.issuedAt : nowSec;
    return (
      nowSec - claims.issuedAt <= KEY_BINDING_WINDOW_SECONDS || judgedAt < this.keyBindingGraceUntil
    );
  }

  /** The surface has proved it holds `publicKey` (the caller checked `surfaceKeyAllows`). */
  recordSurfaceKey(surfaceId: string, publicKey: string): void {
    const held = this.getSurfaceCredentials(surfaceId);
    if (!this.getSurface(surfaceId) || held?.devicePublicKey === publicKey) return;
    this.setSurfaceCredentials(surfaceId, { ...held, devicePublicKey: publicKey });
  }

  /** This surface signed with `publicKey` as it connected or called: it is held to that until it pairs again. */
  recordProvenKey(surfaceId: string, publicKey: string): void {
    if (this.frozen) return;
    this.recordSurfaceKey(surfaceId, publicKey);
    if (this.proving.has(surfaceId)) return;
    this.setProving([...this.proving, surfaceId]);
    this.onHeldToKey?.(surfaceId);
  }

  /** The folder is being copied to another machine: a call answered meanwhile writes nothing to it. */
  freeze(): this {
    this.frozen = true;
    return this;
  }

  /** Whether this surface's rights need proof of its key: it has given it before. */
  mustProveKey(surfaceId: string): boolean {
    return this.proving.has(surfaceId);
  }

  private setProving(surfaceIds: string[]): void {
    writeJsonDurable(join(this.dataDir, PROVING_SURFACES_FILE), surfaceIds);
    this.proving = new Set(surfaceIds);
  }

  // --- host keys (one record per registered host) ---

  /** The record for one host, or null if that host is not registered. */
  getDaemonKey(hostId: string): DaemonKeyRecord | null {
    return this.state.daemonKeys.find((d) => d.hostId === hostId) ?? null;
  }

  /** A host has proved a key issued at `iat` (unix seconds) is its own and in use: every earlier one is dead. */
  hostKeyInUse(hostId: string, iat: number): void {
    const rec = this.getDaemonKey(hostId);
    if (rec !== null && rec.issuedAt !== iat) this.setDaemonKey({ ...rec, issuedAt: iat });
  }

  /**
   * Was a host key minted (`iat`, unix seconds) before the one this host last
   * registered with or proved it uses? A daemonKey carries only the host's id,
   * so without this an old key — one that was revoked, or stolen — would work
   * again the moment the host re-registered under the same id.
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
   * Throws naming the id when it is not a registered host.
   */
  removeHost(hostId: string): void {
    if (!this.isRegisteredHost(hostId)) {
      throw new Error(`Registry.removeHost: no host registered as ${hostId}`);
    }
    const idx = this.state.daemonKeys.findIndex((d) => d.hostId === hostId);
    const rec = this.state.daemonKeys[idx] as DaemonKeyRecord;
    this.state.daemonKeys[idx] = { ...rec, revoked: true };
    this.flush();
  }

  // --- revocation ---
  // Surfaces and hosts are named separately: an id is only ever looked up among
  // the kind the caller means, so a host cannot stand in front of a surface.

  /** Returns false when there is no such surface. */
  revokeSurface(surfaceId: string): boolean {
    const idx = this.state.surfaces.findIndex((s) => s.surfaceId === surfaceId);
    const surface = this.state.surfaces[idx];
    if (!surface) return false;
    this.state.surfaces[idx] = { ...surface, revoked: true };
    this.removePushTokenForSurface(surfaceId);
    this.flush();
    return true;
  }

  isSurfaceRevoked(surfaceId: string): boolean {
    return this.getSurface(surfaceId)?.revoked === true;
  }

  isHostRevoked(hostId: string): boolean {
    return this.state.daemonKeys.find((d) => d.hostId === hostId)?.revoked === true;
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
    /** The phone rings a timer natively from a data-only push. */
    ringsTimers?: boolean;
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
      ...(input.ringsTimers === true ? { ringsTimers: true } : {}),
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
   */
  listPushTokens(accountId: string): string[] {
    // A phone re-paired as a new surface holds the same token under two ids; it
    // must be pushed once, not twice.
    return [...new Set(this.listPushTokenRecords(accountId).map((t) => t.token))];
  }

  /** The same live tokens as `listPushTokens`, with the surface each belongs to. */
  listPushTokenRecords(
    accountId: string,
  ): { surfaceId: string; token: string; ringsNatively?: boolean; ringsTimers?: boolean }[] {
    const tokens = this.state.pushTokens ?? [];
    const revoked = new Set(this.state.surfaces.filter((s) => s.revoked).map((s) => s.surfaceId));
    return tokens
      .filter((t) => !revoked.has(t.surfaceId) && t.accountId === accountId)
      .map((t) => ({
        surfaceId: t.surfaceId,
        token: t.token,
        ...(t.ringsNatively === true ? { ringsNatively: true } : {}),
        ...(t.ringsTimers === true ? { ringsTimers: true } : {}),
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
