// File-backed job store at `<dataDir>/jobs/*.json`.
//
// Atomic writes (temp + fsync + rename), in-memory cache, chokidar watcher
// for external edits (CLI, version control, the cross-chat tool's
// `patch jobs …` flows that hop through this same interface).
//
// This is the canonical owner of job state for the server; cron scheduler,
// webhook ingress, and REST routes all consume the same store.

import { AddressStore, type NewAddress } from './webhook/addresses.js';
import { AddressSecrets } from './webhook/address-secrets.js';
import { defaultKeysDir, platformKeyStore, type AccountKeyStore } from '../secrets-key/index.js';
import type { Delivery } from './webhook/deliveries.js';
import { GroupStore } from './webhook/groups.js';
import { grantedWork, JobGrants } from './grants.js';
import { SubscriptionStore, type Subscription } from './webhook/subscriptions.js';
import type {
  ChangedBy,
  OutsideAccess,
  WebhookAddress,
  WebhookAddressPatch,
  WebhookAddressView,
  WebhookGroupView,
} from '@patch/wire/jobs';
import { isDeepStrictEqual } from 'node:util';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import {
  Job,
  type JobCreateBody,
  type JobPatchBody,
  type JobTrigger,
  type JobTriggerInput,
  type JobsChangeEvent,
  type JobsInterface,
} from './types.js';
import { JOB_ID_REGEX, webhookTarget } from '@patch/wire/jobs';
import { assertValidJobId } from './logs.js';
import {
  assertRecurrenceCanFire,
  assertValidJobBody,
  assertValidQueueing,
  JobValidationError,
} from './validate.js';

export interface JobStoreOptions {
  /** Root data dir; jobs land in `<dataDir>/jobs/`. */
  dataDir: string;
  /** Where the key that locks webhook secrets is kept; by default this platform's store for `dataDir`. */
  addressKeyStore?: (() => AccountKeyStore) | undefined;
  logger: Logger;
  /** Override clock; tests inject deterministic time. */
  nowMs?: () => number;
  /** Override id generator; tests inject deterministic ids. */
  idGenerator?: () => string;
  /** Disable filesystem watcher (tests). */
  watch?: boolean;
}

/** The address a webhook job listens on. */
export function addressOf(job: Job | undefined): string | undefined {
  return job?.trigger.type === 'webhook' ? job.trigger.address : undefined;
}

/** The group a webhook job listens on. */
export function groupOf(job: Job | undefined): string | undefined {
  return job?.trigger.type === 'webhook' ? job.trigger.group : undefined;
}

/** A job as it is kept: the retired time limit, still readable from older files, is not carried. */
function withoutRetired(job: Job): Job {
  if (job.timeoutMinutes === undefined) return job;
  const { timeoutMinutes: _dropped, ...kept } = job;
  return kept;
}

/** The watches and subscriptions a chat may hold when it opens another public address for itself. */
const CHAT_WATCHES_MAX = 20;

export class JobStore implements JobsInterface {
  private readonly jobsDir: string;
  private readonly logger: Logger;
  private readonly nowMs: () => number;
  private readonly idGenerator: () => string;
  private readonly cache = new Map<string, Job>();
  private readonly grants: JobGrants;
  /** The addresses webhook jobs listen on (spec/08 § Addresses). */
  readonly addresses: AddressStore;
  /** The groups of addresses (spec/08 § Webhook groups). */
  readonly groups: GroupStore;
  /** What chats listen on, beside the jobs (spec/08 § Subscriptions). */
  readonly subscriptions: SubscriptionStore;
  private readonly handlers = new Set<(e: JobsChangeEvent) => void>();
  private watcher: FSWatcher | null = null;
  /**
   * Self-write coalescing window (group 10 MAJOR M5). Every time the store
   * writes a file via `writeAtomic` we record the path with a deadline; the
   * chokidar 'add'/'change' callback within the window is suppressed so the
   * cron scheduler doesn't double-register. External edits past the deadline
   * still fire normally.
   */
  private readonly recentSelfWrites = new Map<string, number>();
  private static readonly SELF_WRITE_COALESCE_MS = 500;
  /** Resolves when the chokidar watcher has finished its initial scan.
   * Tests `await store.watcherReady` before mutating files. */
  readonly watcherReady: Promise<void>;
  private watcherReadyResolve: (() => void) | null = null;

  constructor(opts: JobStoreOptions) {
    this.jobsDir = join(opts.dataDir, 'jobs');
    this.logger = opts.logger;
    this.nowMs = opts.nowMs ?? ((): number => Date.now());
    this.idGenerator = opts.idGenerator ?? ((): string => ulid());
    if (!existsSync(this.jobsDir)) mkdirSync(this.jobsDir, { recursive: true });
    this.grants = new JobGrants(opts.dataDir, opts.logger);
    this.addresses = new AddressStore(
      opts.dataDir,
      opts.logger,
      this.nowMs,
      new AddressSecrets(
        opts.dataDir,
        opts.addressKeyStore ??
          (() =>
            platformKeyStore({
              accountDir: opts.dataDir,
              dataDir: opts.dataDir,
              keysDir: defaultKeysDir(),
            })),
      ),
    );
    this.groups = new GroupStore(opts.dataDir, opts.logger, this.nowMs);
    this.subscriptions = new SubscriptionStore({
      dir: join(opts.dataDir, 'subscriptions'),
      logger: opts.logger,
      nowMs: this.nowMs,
    });
    this.loadAll();
    this.watcherReady = new Promise<void>((resolve) => {
      this.watcherReadyResolve = resolve;
    });
    if (opts.watch !== false) {
      this.startWatcher();
    } else {
      this.watcherReadyResolve?.();
      this.watcherReadyResolve = null;
    }
  }

  private loadAll(): void {
    for (const name of readdirSync(this.jobsDir)) {
      if (!name.endsWith('.json')) continue;
      const path = join(this.jobsDir, name);
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(path, 'utf8'));
      } catch (err) {
        this.logger.error({ path, err: (err as Error).message }, 'job: malformed JSON, skipping');
        continue;
      }
      const result = Job.safeParse(raw);
      if (!result.success) {
        this.logger.error({ path, issues: result.error.issues }, 'job: schema rejection, skipping');
        continue;
      }
      if (!JOB_ID_REGEX.test(result.data.id)) {
        this.logger.error({ path, id: result.data.id }, 'job: not a job id, skipping');
        continue;
      }
      this.cache.set(result.data.id, this.grants.apply(withoutRetired(result.data)));
    }
    // A job deleted while another server ran takes its grant with it.
    this.grants.keepOnly(readdirSync(this.jobsDir));
    this.logger.info({ count: this.cache.size }, 'job-store: loaded');
  }

  private startWatcher(): void {
    // Watch the directory itself, natively (inotify / fs.watch). NOT polling:
    // a polling watcher takes its baseline stat of the directory only after it
    // has said `ready`, so a file written in that gap is part of the baseline
    // and is never reported at all — under load the gap grew long enough to
    // lose an external edit for good. A native watcher is registered before
    // `ready` and the kernel queues what happens after.
    this.watcher = chokidar.watch(this.jobsDir, {
      ignoreInitial: true,
      depth: 0,
      awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 25 },
      // Security M1: refuse symlinks. /data/jobs is container-internal but
      // a stray symlink could redirect a watcher event toward /etc.
      followSymlinks: false,
    });
    this.watcher.on('add', (path) => this.handleFsEvent(path, 'add'));
    this.watcher.on('change', (path) => this.handleFsEvent(path, 'change'));
    this.watcher.on('unlink', (path) => this.handleFsEvent(path, 'unlink'));
    this.watcher.on('ready', () => {
      this.watcherReadyResolve?.();
      this.watcherReadyResolve = null;
    });
    this.watcher.on('error', (err) => {
      this.logger.error({ err: (err as Error).message }, 'job-store: watcher error');
    });
  }

  private handleFsEvent(path: string, kind: 'add' | 'change' | 'unlink'): void {
    if (!path.endsWith('.json')) return;
    // Suppress events for files we just wrote ourselves. M5 fix: without
    // this, JobStore.create -> writeAtomic -> emit('created') AND chokidar
    // -> handleFsEvent -> emit('updated') BOTH fire, so CronScheduler
    // registers twice.
    const deadline = this.recentSelfWrites.get(path);
    if (deadline !== undefined) {
      if (this.nowMs() <= deadline) {
        // Self-write within the window — drop and forget the marker.
        this.recentSelfWrites.delete(path);
        return;
      }
      // Window expired; fall through and treat as external.
      this.recentSelfWrites.delete(path);
    }
    if (kind === 'unlink') {
      const id = path
        .split('/')
        .pop()
        ?.replace(/\.json$/, '');
      if (!id) return;
      const had = this.cache.delete(id);
      this.grants.forget(id);
      if (had) this.emit({ type: 'deleted', id });
      return;
    }
    let raw: string;
    try {
      raw = readFileSync(path, 'utf8');
    } catch (err) {
      this.logger.warn(
        { path, err: (err as Error).message },
        'job-store: read failed during fs event',
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      this.logger.error(
        { path, err: (err as Error).message },
        'job-store: malformed JSON on fs event, ignoring',
      );
      return;
    }
    const result = Job.safeParse(parsed);
    if (!result.success) {
      this.logger.error(
        { path, issues: result.error.issues },
        'job-store: schema rejection on fs event, ignoring',
      );
      return;
    }
    const job = this.grants.apply(withoutRetired(result.data));
    const existed = this.cache.has(job.id);
    this.cache.set(job.id, job);
    this.emit(existed ? { type: 'updated', job } : { type: 'created', job });
  }

  /**
   * A server from before `restricted`, or a job's `disabledTools` or `commandChatId`, does not load a
   * record that says it, so it would not count it as a listener and could delete the address, secret
   * and all, with another listener.
   */
  private keepForOlderServers(unread: boolean, addressId: string | undefined): void {
    if (unread && addressId !== undefined) this.addresses.keep(addressId);
  }

  private writeAtomic(job: Job): void {
    this.keepForOlderServers(
      (job.restricted ?? job.disabledTools ?? job.commandChatId) !== undefined,
      addressOf(job),
    );
    // Defense-in-depth: id is server-generated as `j_<ulid>` so this should
    // never throw, but assert anyway so a future bug can't open a traversal.
    assertValidJobId(job.id);
    const path = join(this.jobsDir, `${job.id}.json`);
    // Mark this path as a self-write so the chokidar callback within the
    // coalescing window can be suppressed. See M5 / handleFsEvent.
    this.recentSelfWrites.set(path, this.nowMs() + JobStore.SELF_WRITE_COALESCE_MS);
    const tmp = `${path}.tmp-${process.pid}-${this.nowMs()}`;
    // The grant goes first, to its own file: a crash between the two leaves less access, not more.
    this.grants.record(job);
    const { outsideAccess: _kept, ...stored } = job;
    const body = JSON.stringify(stored, null, 2);
    writeFileSync(tmp, body, 'utf8');
    const fd = openSync(tmp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  }

  private emit(event: JobsChangeEvent): void {
    for (const h of this.handlers) {
      try {
        h(event);
      } catch (err) {
        this.logger.error(
          { err: (err as Error).message, type: event.type },
          'job-store: change handler threw',
        );
      }
    }
  }

  list(): Job[] {
    return [...this.cache.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): Job | null {
    return this.cache.get(id) ?? null;
  }

  create(body: JobCreateBody, by: ChangedBy = { person: false }): Job {
    const existing = body.id === undefined ? undefined : this.get(body.id);
    if (existing) return existing;
    // Semantic gate (cron / JSONata) — the SINGLE source of truth shared by
    // every CRUD surface (REST, host UDS, RPC bridge). Throws on bad input.
    assertValidJobBody(body);
    assertValidQueueing(body);
    const now = this.nowMs();
    assertRecurrenceCanFire(body.trigger, new Date(now));
    this.assertFollowable(undefined, body.trigger);
    const id = body.id ?? `j_${this.idGenerator()}`;
    const plan = this.planTrigger(id, body.name, undefined, body.trigger, by);
    const job: Job = {
      id,
      name: body.name,
      enabled: body.enabled ?? true,
      trigger: plan.trigger,
      filter: body.filter ?? null,
      ...(body.gate !== undefined && body.gate !== null ? { gate: body.gate } : {}),
      action: body.action,
      ...(body.concurrency !== undefined ? { concurrency: body.concurrency } : {}),
      ...(body.queueing !== undefined ? { queueing: body.queueing } : {}),
      ...(body.fireBudget !== undefined ? { fireBudget: body.fireBudget } : {}),
      ...(body.window !== undefined && body.window !== null ? { window: body.window } : {}),
      ...(body.oneOff !== undefined ? { oneOff: body.oneOff } : {}),
      ...(body.group !== undefined ? { group: body.group } : {}),
      ...(body.restricted ? { restricted: true as const } : {}),
      ...(body.commandChatId !== undefined ? { commandChatId: body.commandChatId } : {}),
      ...(body.disabledTools?.length ? { disabledTools: body.disabledTools } : {}),
      // `null` means "use the default" same as omitted, since a brand-new
      // job has no stored override to clear either way (spec/08 § Autonomy
      // prompt).
      ...(body.autonomyPrompt !== undefined && body.autonomyPrompt !== null
        ? { autonomyPrompt: body.autonomyPrompt }
        : {}),
      createdAt: now,
      updatedAt: now,
    };
    plan.apply();
    this.writeAtomic(job);
    this.cache.set(job.id, job);
    this.emit({ type: 'created', job });
    return job;
  }

  patch(id: string, body: JobPatchBody, by: ChangedBy = { person: false }): Job {
    const before = this.cache.get(id);
    const { job: next, apply } = this.merge(id, body, by);
    apply();
    // `next` was copied before `apply`, which drops the stored grant when it changes the address.
    const dropped = this.cache.get(id)?.outsideAccess === undefined;
    if (dropped || (before && !by.person && runsDifferently(before, next))) {
      delete next.outsideAccess;
    }
    this.writeAtomic(next);
    this.cache.set(id, next);
    if (before) this.dropIfUnused(addressOf(before));
    this.emit({ type: 'updated', job: next });
    return next;
  }

  /**
   * What the job would be with `body` applied — validated exactly as `patch`
   * validates it, but never written, cached or emitted. Lets the editor's Run
   * now fire the draft on screen rather than the saved copy (spec/08 § Manual
   * run).
   */
  preview(id: string, body: JobPatchBody): Job {
    return this.merge(id, body, { person: false }, true).job;
  }

  /**
   * The account's time zone moved from `from` to `to`: every job whose schedule or run window is
   * in `from` is in `to` now, and its schedule is registered again. Jobs in any other zone stay.
   * Not an edit of what a job runs, so a job keeps its outside-access grant. One job at a time, each
   * written whole, and a job already moved no longer matches, so a move cut short is finished by
   * running it again. Returns how many jobs moved.
   */
  moveZone(from: string, to: string): number {
    let moved = 0;
    for (const job of this.list()) {
      const t = job.trigger;
      const triggerHere =
        (t.type === 'cron' && (t.timezone ?? 'UTC') === from) ||
        (t.type === 'recurrence' && t.timezone === from);
      const windowHere = job.window?.timezone === from;
      if (!triggerHere && !windowHere) continue;
      const next: Job = {
        ...job,
        ...(triggerHere ? { trigger: { ...t, timezone: to } as JobTrigger } : {}),
        ...(windowHere && job.window ? { window: { ...job.window, timezone: to } } : {}),
        updatedAt: this.nowMs(),
      };
      this.writeAtomic(next);
      this.cache.set(next.id, next);
      this.emit({ type: 'updated', job: next });
      moved += 1;
    }
    return moved;
  }

  // ---- Addresses (spec/08 § Addresses) ------------------------------------

  /** The jobs listening on an address. */
  jobsOnAddress(id: string): Job[] {
    return this.list().filter((j) => addressOf(j) === id);
  }

  /** How many jobs and subscriptions listen on an address. */
  private listenersOn(id: string): number {
    return this.jobsOnAddress(id).length + this.subscriptions.onAddress(id).length;
  }

  /** The jobs listening on a group. */
  jobsOnGroup(id: string): Job[] {
    return this.list().filter((j) => groupOf(j) === id);
  }

  listAddresses(): WebhookAddressView[] {
    return this.addresses.list().map((a) => ({ ...a, jobCount: this.listenersOn(a.id) }));
  }

  getAddress(id: string): WebhookAddressView | null {
    const a = this.addresses.get(id);
    return a ? { ...a, jobCount: this.listenersOn(id) } : null;
  }

  /** Change an address; every job on it sees the change. */
  patchAddress(
    id: string,
    patch: WebhookAddressPatch,
    by: ChangedBy = { person: false },
  ): WebhookAddressView {
    const current = this.addresses.get(id);
    if (!current) throw new JobValidationError(`address not found: ${id}`, 'address');
    if (patch.check) this.assertCheckedIfShared({ ...current, check: patch.check });
    // Who may send, and the name, which labels what a group's listeners are told, outside the mark.
    const reaches = (a: typeof current): unknown => [a.name, a.check, a.secret, a.handshake];
    const before = structuredClone(reaches(current));
    const next = this.addresses.patch(id, patch);
    if (!by.person && !isDeepStrictEqual(before, reaches(next))) this.dropGrantsOnAddress(id);
    return { ...next, jobCount: this.listenersOn(id) };
  }

  /** Everything an address's requests reach, by itself and through its groups. */
  private reachedBy({ id, groups = [] }: Pick<WebhookAddress, 'id' | 'groups'>) {
    return [
      ...this.jobsOnAddress(id),
      ...groups.flatMap((g) => this.jobsOnGroup(g)),
      ...this.subscriptions.onAddress(id, groups),
    ];
  }

  /** An address with no check lets any request fire what it reaches, so that can be only one, `joining` included. */
  private assertCheckedIfShared(
    address: Pick<WebhookAddress, 'id' | 'groups' | 'check'>,
    joining?: string,
  ): void {
    if (address.check.type !== 'none') return;
    const reached = new Set(this.reachedBy(address).map((l) => l.id));
    if (joining !== undefined) reached.add(joining);
    if (reached.size > 1) {
      throw new JobValidationError(
        'an address with no check can have only one job, or every request would fire all of them: add a check to the address first',
        'trigger.address',
      );
    }
  }

  /** An address nobody listens on any more goes with its last job, unless it was made on its own. */
  private dropIfUnused(addressId: string | undefined): void {
    if (addressId === undefined || this.listenersOn(addressId) > 0) return;
    if (this.addresses.get(addressId)?.standalone === true) return;
    this.addresses.delete(addressId);
  }

  createStandaloneAddress(
    input: NewAddress,
    by: ChangedBy = { person: false },
  ): WebhookAddressView {
    for (const g of input.groups ?? []) {
      if (!this.groups.get(g)) throw new JobValidationError(`group not found: ${g}`, 'groups');
    }
    this.assertCheckedIfShared(input);
    const a = this.addresses.create({ ...input, standalone: true }, by);
    if (!by.person) for (const g of input.groups ?? []) this.dropGrantsOnGroup(g);
    return { ...a, jobCount: 0 };
  }

  /** Drops the grant of everything an address's requests reach. */
  private dropGrantsOnAddress(id: string): void {
    this.dropGrants(this.reachedBy(this.addresses.get(id) ?? { id }));
  }

  /** Drops the grant of everything listening on a group, when more can now reach it. */
  private dropGrantsOnGroup(id: string): void {
    this.dropGrants([...this.jobsOnGroup(id), ...this.subscriptions.onGroup(id)]);
  }

  private dropGrants(listeners: { id: string; outsideAccess?: OutsideAccess }[]): void {
    for (const l of listeners) {
      if (l.outsideAccess !== undefined) this.setOutsideAccess(l.id, null);
    }
  }

  /** Subscriptions and watches belong to a chat and go with what they listen on; any other job is the owner's to move first. */
  deleteAddress(id: string): void {
    if (!this.addresses.get(id))
      throw new JobValidationError(`address not found: ${id}`, 'address');
    const ordinary = this.jobsOnAddress(id);
    if (ordinary.length > 0) {
      throw new JobValidationError(
        `${ordinary.length} job${ordinary.length === 1 ? '' : 's'} listen${ordinary.length === 1 ? 's' : ''} on this address (${ordinary
          .slice(0, 3)
          .map((j) => j.name)
          .join(', ')}): delete or move ${ordinary.length === 1 ? 'it' : 'them'} first`,
        'address',
      );
    }
    for (const s of this.subscriptions.onAddress(id)) this.subscriptions.remove(s.id);
    this.addresses.delete(id);
  }

  rotateSecret(
    id: string,
    secret: string,
    keepOldUntil: number | null,
    by: ChangedBy = { person: false },
  ): WebhookAddressView {
    if (!this.addresses.get(id))
      throw new JobValidationError(`address not found: ${id}`, 'address');
    const a = this.addresses.rotate(id, secret, keepOldUntil);
    if (!by.person) this.dropGrantsOnAddress(id);
    return { ...a, jobCount: this.listenersOn(id) };
  }

  endPreviousSecret(id: string): WebhookAddressView {
    if (!this.addresses.get(id))
      throw new JobValidationError(`address not found: ${id}`, 'address');
    const a = this.addresses.endPrevious(id);
    return { ...a, jobCount: this.listenersOn(id) };
  }

  armHandshake(id: string): WebhookAddressView {
    if (this.addresses.get(id)?.handshake?.type !== 'saveSecret') {
      throw new JobValidationError(
        `address ${id} has no handshake that sets its secret`,
        'address',
      );
    }
    return { ...this.addresses.armHandshake(id), jobCount: this.listenersOn(id) };
  }

  secretProblem(id: string): string | undefined {
    return this.addresses.secretProblem(id);
  }

  rememberDelivery(id: string, delivery: Delivery): 'new' | 'duplicate' | 'full' {
    return this.addresses.rememberDelivery(id, delivery);
  }

  // ---- Groups (spec/08 § Webhook groups) ----------------------------------

  private groupView(id: string): WebhookGroupView {
    const g = this.groups.get(id);
    if (!g) throw new JobValidationError(`group not found: ${id}`, 'group');
    return {
      ...g,
      addresses: this.addresses
        .list()
        .filter((a) => a.groups?.includes(id))
        .map((a) => a.id),
      jobCount: this.jobsOnGroup(id).length + this.subscriptions.onGroup(id).length,
    };
  }

  listGroups(): WebhookGroupView[] {
    return this.groups.list().map((g) => this.groupView(g.id));
  }

  getGroup(id: string): WebhookGroupView | null {
    return this.groups.get(id) ? this.groupView(id) : null;
  }

  private checkAddresses(ids: string[]): void {
    for (const a of ids) {
      if (!this.addresses.get(a))
        throw new JobValidationError(`address not found: ${a}`, 'addresses');
    }
  }

  createGroup(name: string, addressIds: string[]): WebhookGroupView {
    this.checkAddresses(addressIds);
    let group;
    try {
      group = this.groups.create(`g_${this.idGenerator()}`, name);
    } catch (err) {
      throw new JobValidationError((err as Error).message, 'name');
    }
    this.addToGroup(group.id, addressIds);
    return this.groupView(group.id);
  }

  renameGroup(id: string, name: string): WebhookGroupView {
    if (!this.groups.get(id)) throw new JobValidationError(`group not found: ${id}`, 'group');
    try {
      this.groups.rename(id, name);
    } catch (err) {
      throw new JobValidationError((err as Error).message, 'name');
    }
    return this.groupView(id);
  }

  /** The group goes, and with it every job and subscription listening on it. Its addresses stay. */
  deleteGroup(id: string): void {
    if (!this.groups.get(id)) throw new JobValidationError(`group not found: ${id}`, 'group');
    for (const j of this.jobsOnGroup(id)) this.delete(j.id);
    for (const s of this.subscriptions.onGroup(id)) this.subscriptions.remove(s.id);
    for (const a of this.addresses.list()) {
      if (a.groups?.includes(id)) {
        this.addresses.setGroups(
          a.id,
          a.groups.filter((g) => g !== id),
        );
      }
    }
    this.groups.delete(id);
  }

  addToGroup(
    id: string,
    addressIds: string[],
    by: ChangedBy = { person: false },
  ): WebhookGroupView {
    if (!this.groups.get(id)) throw new JobValidationError(`group not found: ${id}`, 'group');
    this.checkAddresses(addressIds);
    const joining = addressIds
      .map((aid) => this.addresses.get(aid)!)
      .filter((a) => !a.groups?.includes(id))
      .map((a) => ({ ...a, groups: [...(a.groups ?? []), id] }));
    for (const a of joining) this.assertCheckedIfShared(a);
    for (const a of joining) this.addresses.setGroups(a.id, a.groups);
    if (!by.person && joining.length > 0) this.dropGrantsOnGroup(id);
    return this.groupView(id);
  }

  removeFromGroup(id: string, addressIds: string[]): WebhookGroupView {
    if (!this.groups.get(id)) throw new JobValidationError(`group not found: ${id}`, 'group');
    this.checkAddresses(addressIds);
    for (const aid of addressIds) {
      const a = this.addresses.get(aid)!;
      if (a.groups?.includes(id)) {
        this.addresses.setGroups(
          aid,
          a.groups.filter((g) => g !== id),
        );
      }
    }
    return this.groupView(id);
  }

  /**
   * What a webhook trigger from a client becomes: the address the job is on,
   * and the address writes to make once the rest of the body has passed.
   * `existing` is the job as it is now (absent on create).
   */
  /**
   * A chat's subscription or watch on what the trigger names. Settings for a new address make one
   * that goes with the subscription.
   */
  subscribe(
    chatId: string,
    trigger: JobTriggerInput,
    rest: {
      filter: string | null;
      line: string;
      expiresAt?: number | undefined;
      restricted?: true | undefined;
    },
    by: ChangedBy = { person: false },
  ): Subscription {
    if (rest.filter !== null) assertValidJobBody({ filter: rest.filter });
    const id = `j_${this.idGenerator()}`;
    const plan = this.planTrigger(id, rest.line, undefined, trigger, by);
    const target = plan.trigger.type === 'webhook' ? webhookTarget(plan.trigger) : null;
    if (target === null)
      throw new JobValidationError('a subscription listens on a webhook or a group', 'trigger');
    const opensAddress = target.kind === 'address' && !this.addresses.get(target.id);
    if (opensAddress && this.subscriptions.ofChat(chatId).length >= CHAT_WATCHES_MAX) {
      throw new JobValidationError(
        `This chat already has ${CHAT_WATCHES_MAX} webhook watches and subscriptions. End one with patch_watch_webhook_cancel or patch_unsubscribe before watching a new webhook.`,
        'trigger',
      );
    }
    plan.apply();
    const sub: Subscription = {
      id,
      chatId,
      ...(rest.restricted ? { restricted: true as const } : {}),
      ...(target.kind === 'group' ? { group: target.id } : { address: target.id }),
      filter: rest.filter,
      line: rest.line,
      ...(rest.expiresAt !== undefined ? { expiresAt: rest.expiresAt } : {}),
      createdAt: this.nowMs(),
    };
    this.keepForOlderServers(sub.restricted === true, sub.address);
    this.subscriptions.put(sub);
    return sub;
  }

  resubscribe(
    sub: Subscription,
    change: { filter?: string; line?: string; restricted?: true | undefined },
    by: ChangedBy = { person: false },
  ): Subscription {
    if (change.filter !== undefined) assertValidJobBody({ filter: change.filter });
    const next = {
      ...sub,
      ...(change.filter !== undefined ? { filter: change.filter } : {}),
      ...(change.line !== undefined ? { line: change.line } : {}),
      ...(change.restricted ? { restricted: true as const } : {}),
    };
    if (!by.person && (next.filter !== sub.filter || next.line !== sub.line)) {
      delete next.outsideAccess;
    }
    this.keepForOlderServers(next.restricted === true, next.address);
    this.subscriptions.put(next);
    return next;
  }

  /** A person's grant or revocation, for a job or a subscription. False when there is neither. */
  setOutsideAccess(id: string, access: OutsideAccess | null): boolean {
    const subscription = this.subscriptions.get(id);
    if (subscription) {
      const { outsideAccess: _was, ...rest } = subscription;
      this.subscriptions.put(access ? { ...rest, outsideAccess: access } : rest);
      return true;
    }
    const job = this.cache.get(id);
    if (!job) return false;
    const { outsideAccess: _was, ...rest } = job;
    const next: Job = access ? { ...rest, outsideAccess: access } : rest;
    this.writeAtomic(next);
    this.cache.set(id, next);
    this.emit({ type: 'updated', job: next });
    return true;
  }

  /**
   * Once, at the update that began restricting: every webhook job, subscription and watch that
   * exists keeps what it could do. The marker stops anything made later being granted.
   */
  grantAtUpgrade(dataDir: string): void {
    const marker = join(dataDir, 'outside-access-upgrade');
    if (existsSync(marker)) return;
    const jobs = this.list().filter(
      (j) => j.trigger.type === 'webhook' && j.action.type !== 'script',
    );
    for (const { id } of [...jobs, ...this.subscriptions.list()]) {
      this.setOutsideAccess(id, 'upgrade');
    }
    writeFileSync(marker, `${new Date(this.nowMs()).toISOString()}\n`, 'utf8');
  }

  /** Ends a subscription; an address made for it goes too, unless it was made on its own. */
  unsubscribe(id: string): boolean {
    const sub = this.subscriptions.get(id);
    if (!sub || !this.subscriptions.remove(id)) return false;
    this.dropIfUnused(sub.address);
    return true;
  }

  private planTrigger(
    jobId: string,
    jobName: string,
    existing: Job | undefined,
    input: JobTriggerInput | undefined,
    by: ChangedBy = { person: false },
    dry = false,
  ): { trigger: JobTrigger; apply: () => void } {
    const none = (trigger: JobTrigger): { trigger: JobTrigger; apply: () => void } => ({
      trigger,
      apply: () => {},
    });
    if (input === undefined) return none(existing!.trigger);
    if (input.type !== 'webhook') return none(input);
    const path = input.path !== undefined ? { path: input.path } : {};
    if ('group' in input || 'address' in input) {
      const target = webhookTarget(input);
      if (target === null) {
        throw new JobValidationError(
          'a webhook trigger names exactly one of `address` and `group`',
          'trigger.address',
        );
      }
      if (target.kind === 'group') {
        if (!this.groups.get(target.id)) {
          throw new JobValidationError(`group not found: ${target.id}`, 'trigger.group');
        }
        if (!existing || groupOf(existing) !== target.id) {
          for (const a of this.addresses.list())
            if (a.groups?.includes(target.id)) this.assertCheckedIfShared(a, jobId);
        }
        return none({ type: 'webhook', group: target.id, ...path });
      }
      const address = this.addresses.get(target.id);
      if (!address) {
        throw new JobValidationError(`address not found: ${target.id}`, 'trigger.address');
      }
      if (!existing || addressOf(existing) !== address.id)
        this.assertCheckedIfShared(address, jobId);
      return none({ type: 'webhook', address: address.id, ...path });
    }
    // Settings for an address. With a name it is a new address, which the job
    // moves to (the one it leaves goes if nobody else is on it). An older client
    // sends no name: the settings are the job's own, so they change the address
    // the job is alone on, and its URL does not change under a sender.
    if (!('check' in input)) {
      throw new JobValidationError(
        'a webhook trigger names an address or a group',
        'trigger.address',
      );
    }
    const current = input.addressName === undefined && existing ? addressOf(existing) : undefined;
    if (current !== undefined && this.addresses.get(current)) {
      const others =
        this.jobsOnAddress(current).filter((j) => j.id !== jobId).length +
        this.subscriptions.onAddress(current).length;
      if (others > 0) {
        throw new JobValidationError(
          `this job's address is used by ${others} other job${others === 1 ? '' : 's'}: change the address itself, or pick another address`,
          'trigger.address',
        );
      }
      const settings = {
        ...(input.addressName !== undefined ? { name: input.addressName } : {}),
        preset: input.preset ?? null,
        secret: input.secret ?? null,
        check: input.check,
        handshake: input.handshake ?? null,
      };
      return {
        trigger: { type: 'webhook', address: current, ...path },
        apply: () => {
          if (!dry) this.patchAddress(current, settings, by);
        },
      };
    }
    const id = dry ? 'preview' : `a_${this.idGenerator()}`;
    return {
      trigger: { type: 'webhook', address: id, ...path },
      apply: () => {
        if (dry) return;
        this.addresses.create(
          {
            id,
            name: input.addressName ?? jobName,
            ...(input.preset !== undefined ? { preset: input.preset } : {}),
            ...(input.secret !== undefined ? { secret: input.secret } : {}),
            check: input.check,
            ...(input.handshake !== undefined ? { handshake: input.handshake } : {}),
          },
          by,
        );
      },
    };
  }

  /**
   * A `follows` trigger must name a job that exists, and must not close a loop
   * (a job following itself, directly or through a chain) — a loop would fire
   * forever (spec/08 § Follows). `id` is the job being written, absent on create.
   */
  private assertFollowable(id: string | undefined, trigger: JobTriggerInput | undefined): void {
    if (!trigger || trigger.type !== 'follows') return;
    const seen = new Set<string>();
    let cur: string = trigger.jobId;
    if (!this.cache.has(cur)) {
      throw new JobValidationError(`followed job not found: ${cur}`, 'trigger.jobId');
    }
    while (!seen.has(cur)) {
      if (cur === id) {
        throw new JobValidationError(
          'a job cannot follow itself, even through a chain',
          'trigger.jobId',
        );
      }
      seen.add(cur);
      const t = this.cache.get(cur)?.trigger;
      if (!t || t.type !== 'follows') return;
      cur = t.jobId;
    }
  }

  private merge(
    id: string,
    body: JobPatchBody,
    by: ChangedBy,
    dry = false,
  ): { job: Job; apply: () => void } {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`job not found: ${id}`);
    assertValidJobBody(body);
    // Only a NEW rule — the editor re-sends the stored one with every save.
    const t = body.trigger;
    const e = existing.trigger;
    const plan = this.planTrigger(id, body.name ?? existing.name, existing, t, by, dry);
    const unchanged =
      t?.type === 'recurrence' &&
      e.type === 'recurrence' &&
      t.rrule === e.rrule &&
      t.timezone === e.timezone;
    if (!unchanged) assertRecurrenceCanFire(t, new Date(this.nowMs()));
    this.assertFollowable(id, t);
    const next: Job = {
      ...existing,
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.trigger !== undefined ? { trigger: plan.trigger } : {}),
      ...(body.filter !== undefined ? { filter: body.filter } : {}),
      ...(body.action !== undefined ? { action: body.action } : {}),
      ...(body.oneOff !== undefined ? { oneOff: body.oneOff } : {}),
      // Put away / brought back (spec/08 § Archived jobs). Written on its own
      // — it never touches `enabled`, so un-archiving restores the job exactly
      // as it was rather than guessing whether it should now run.
      ...(body.archived !== undefined ? { archived: body.archived } : {}),
      // Free-text organisational label (spec/08 § Groups). An omitted key
      // leaves the job's current group alone; `''` clears it — ordinary
      // string-field semantics, no separate null-to-clear convention.
      ...(body.group !== undefined ? { group: body.group } : {}),
      ...(body.restricted ? { restricted: true as const } : {}),
      ...(body.commandChatId !== undefined ? { commandChatId: body.commandChatId } : {}),
      ...(body.disabledTools?.length
        ? {
            disabledTools: [...new Set([...(existing.disabledTools ?? []), ...body.disabledTools])],
          }
        : {}),
      ...(body.autonomyPrompt !== undefined && body.autonomyPrompt !== null
        ? { autonomyPrompt: body.autonomyPrompt }
        : {}),
      updatedAt: this.nowMs(),
    };
    // `null` is the explicit "remove the limit" instruction (spec/08
    // § Concurrency); omitting the key leaves whatever the job already has.
    if (body.concurrency === null) delete next.concurrency;
    else if (body.concurrency !== undefined) next.concurrency = body.concurrency;
    // Retired: a time limit is accepted from an older app and ignored, and one already saved goes.
    delete next.timeoutMinutes;
    if (body.fireBudget === null) delete next.fireBudget;
    else if (body.fireBudget !== undefined) next.fireBudget = body.fireBudget;
    // A job the server switched off keeps its problem until its trigger is rewritten,
    // and cannot be switched back on before that.
    if (body.trigger !== undefined) delete next.problem;
    if (next.problem !== undefined && body.enabled === true) {
      throw new JobValidationError(next.problem, 'enabled');
    }
    // Same convention for the gate (spec/08 § Gate): null removes it.
    if (body.gate === null) delete next.gate;
    else if (body.gate !== undefined) next.gate = body.gate;
    // Same convention for the queueing mode (spec/08 § Queueing).
    if (body.queueing === null) delete next.queueing;
    else if (body.queueing !== undefined) next.queueing = body.queueing;
    assertValidQueueing(next);
    // Same convention for the run window (spec/08 § Run window).
    if (body.window === null) delete next.window;
    else if (body.window !== undefined) next.window = body.window;
    // `null` is the explicit "back to default" instruction (spec/08
    // § Autonomy prompt); omitting the key leaves whatever override the job
    // already has.
    if (body.autonomyPrompt === null) delete next.autonomyPrompt;
    // An enabled job is never expired (spec/08 § One-off jobs): enabling is
    // exactly how a retired one-off is re-armed, so the stamp comes off here
    // rather than leaving a job that reads "retired" while firing again.
    if (body.enabled === true) delete next.expiredAt;
    return { job: next, apply: plan.apply };
  }

  delete(id: string): boolean {
    if (!this.cache.has(id)) return false;
    const path = join(this.jobsDir, `${id}.json`);
    if (existsSync(path)) rmSync(path);
    const address = addressOf(this.cache.get(id));
    this.cache.delete(id);
    this.grants.forget(id);
    this.dropIfUnused(address);
    this.emit({ type: 'deleted', id });
    return true;
  }

  enable(id: string): Job {
    return this.patch(id, { enabled: true });
  }

  disable(id: string): Job {
    return this.patch(id, { enabled: false });
  }

  /**
   * Retire a one-off job (spec/08 § One-off jobs). The ONLY write path for
   * `expiredAt`, which is why it is not reachable through `patch()` — the
   * patch body has no such field and its `.strict()` refuses one.
   *
   * Returns null, changing nothing, when there is nothing to retire: no such
   * job, not a one-off, or already carrying a stamp. That last case is what
   * makes a second fire settling `ok` harmless.
   */
  expireOneOff(id: string, at: number): Job | null {
    const existing = this.cache.get(id);
    if (!existing) return null;
    if (existing.oneOff !== true) return null;
    if (existing.expiredAt !== undefined) return null;
    const next: Job = { ...existing, enabled: false, expiredAt: at, updatedAt: this.nowMs() };
    this.writeAtomic(next);
    this.cache.set(id, next);
    this.emit({ type: 'updated', job: next });
    return next;
  }

  onChange(handler: (e: JobsChangeEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.subscriptions.close();
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }
}

/** Whether an edit changes what a fire runs, what it is told, or what reaches it. */
function runsDifferently(before: Job, after: Job): boolean {
  return grantedWork(before) !== grantedWork(after);
}
