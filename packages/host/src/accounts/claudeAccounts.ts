// The host's Claude accounts (spec/10 § Backend credentials): the stored keys,
// which of them a turn may run on, what each has spent, and what to tell
// surfaces. Codex's equivalent is `codexAccounts.ts`.
//
// Built at boot with what exists then; `attach` hands it the services that are
// built later (the Daemon, the outbox, the link). Anything that needs one of
// them before `attach` throws.

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Logger } from 'pino';
import {
  loadLegacyClaudeOAuth,
  readPatchStore,
  setAccountOrganization,
  writePatchStore,
  type LoadClaudeOAuthOptions,
} from '@patch/auth';
import {
  bedrockCapResetsAt,
  bedrockSpentThisMonth,
  refusingRateLimitScope,
  rejectedRateLimitScope,
  type HostAccountEvent,
  type SettingsSnapshotEvent,
  type SharedSecrets,
  type WireEvent,
} from '@patch/wire';
import { readAccountExhaustion, writeAccountExhaustion } from '../accountAvailabilityStore.js';
import {
  AccountRotation,
  parseLimitResetsAt,
  type FailoverAccount,
  type RouteOptions,
} from '../accountFailover.js';
import { AccountUsageTracker } from '../accountUsage.js';
import {
  BEDROCK_CAP_REACHED,
  BedrockSignIn,
  bedrockCappedWith,
  bedrockRunOf,
  checkAwsProfile,
  claudeAccountsIdentity,
  pendingBedrockSpendUsd,
  readAwsProfiles,
} from '../bedrockAccounts.js';
import type { Daemon } from '../chatRunner.js';
import { CreditResume } from '../creditResume.js';
import type { OAuthCheckResult } from '../hostOptions.js';
import type { HostLifecycle } from '../hostLifecycle.js';
import type { HostSettings } from '../hostSettings.js';
import type { MetaStore } from '../meta.js';
import type { Outbox } from '../outbox.js';
import type { ClaudeOneShotDeps } from '../claudeOneShot.js';
import { buildClaudeReport } from './claudeReport.js';
import { refuseTurn } from './claudeRefusal.js';
import type { AccountLimitInfo, AccountRouting, TurnAccountHint } from '../providerAdapters.js';
import { makeResolveOAuth } from '../registration.js';
import type { UsageHistoryStore } from '../usageHistory.js';

type Store = NonNullable<ReturnType<typeof readPatchStore>>;
type StoredAccount = Store['accounts'][number];
type SharedClaude = SharedSecrets['claude'];

export interface ClaudeAccountsOptions {
  logger: Logger;
  lifecycle: Pick<HostLifecycle, 'own'>;
  oauthOpts: LoadClaudeOAuthOptions;
  patchHome: string;
  sdkBackend: 'mock' | 'real';
  claudeCredentialsPath: string | undefined;
  /** Whether the boot credential check found no error. */
  credentialOk: boolean;
}

/** The services built after the boot, handed over once by `attach`. */
export interface ClaudeAccountsLate {
  hostId: string;
  daemon: Pick<Daemon, 'chatState' | 'accounts' | 'parks'>;
  outbox: Pick<Outbox, 'pending'>;
  settings: Pick<HostSettings, 'accountStrategy'>;
  metaStore: Pick<MetaStore, 'read'>;
  usageHistory: Pick<UsageHistoryStore, 'append'>;
  /** To every surface. */
  emit: (event: WireEvent) => void;
  /** To the server only. */
  send: (event: WireEvent) => void;
  /** The backend credential state changed: the host description says so too. */
  onCredentialState: () => void;
}

export class ClaudeAccounts {
  readonly #rotation: AccountRotation;
  readonly usage: AccountUsageTracker;
  readonly #signIn: BedrockSignIn;
  readonly resolveOAuth: ReturnType<typeof makeResolveOAuth>;
  readonly #o: ClaudeAccountsOptions;
  readonly #creditResume: CreditResume;
  readonly #capMarked = new Set<string>();
  #late: ClaudeAccountsLate | undefined;
  #credentialOk: boolean;
  #shared: SharedClaude = [];
  #heldElsewhere: NonNullable<SettingsSnapshotEvent['claudeHeldElsewhere']> = [];

  constructor(o: ClaudeAccountsOptions) {
    this.#o = o;
    this.#credentialOk = o.credentialOk;
    const availabilityPath = join(o.patchHome, 'account-availability.json');
    this.#rotation = new AccountRotation(
      () => Date.now(),
      readAccountExhaustion(availabilityPath),
      (entries) => writeAccountExhaustion(availabilityPath, entries),
    );
    this.resolveOAuth = makeResolveOAuth({
      sdkBackend: o.sdkBackend,
      logger: o.logger,
      ...(o.claudeCredentialsPath !== undefined
        ? { claudeCredentialsPath: o.claudeCredentialsPath }
        : {}),
    });
    this.#creditResume = new CreditResume({
      rotation: this.#rotation,
      resumeParked: () => this.#attached().daemon.parks.releaseAll(),
      refreshUsage: () => void this.usage.refreshAll(true),
      hasOrphanedParks: () => this.#attached().daemon.parks.hasOrphanedCreditParks(),
      hasCreditParks: () => this.#attached().daemon.parks.hasCreditParks(),
      report: () => this.#publish(),
      readings: () =>
        this.#storedAccounts().flatMap((a) => {
          const entry = this.usage.get(a.id);
          return entry === undefined
            ? []
            : [{ accountId: a.id, blocked: entry.reading.blocked, at: entry.reading.at }];
        }),
      logger: o.logger,
    });
    this.#signIn = new BedrockSignIn({
      accounts: () => this.#storedAccounts(),
      check: (awsProfile) => checkAwsProfile(awsProfile, { profiles: () => this.awsProfiles() }),
      onChange: () => this.#publish(),
      logger: o.logger,
    });
    this.usage = new AccountUsageTracker({
      // Never a Bedrock account: its probe would be a paid call (spec/10 § Usage).
      accounts: () => this.#storedAccounts().filter((a) => !a.bedrock),
      tokenFor: async (accountId) => {
        const resolved = await this.resolveOAuth(accountId);
        return resolved.ok ? resolved.accessToken : undefined;
      },
      onChange: () => this.#publish(),
      // A reading can restart work stalled on credit, and is the only event that
      // covers an account sidelined with no stated reset.
      onReading: (accountId, reading) => {
        const { session, week } = reading.windows;
        this.#attached().usageHistory.append({
          ts: reading.at,
          accountId,
          label: this.label(accountId) ?? accountId,
          ...(session?.utilization !== undefined ? { session: session.utilization } : {}),
          ...(week?.utilization !== undefined ? { week: week.utilization } : {}),
          ...(session?.resetsAt !== undefined ? { sessionResetsAt: session.resetsAt } : {}),
          ...(week?.resetsAt !== undefined ? { weekResetsAt: week.resetsAt } : {}),
        });
        if (reading.blocked) return;
        this.#creditResume.observedUsable(accountId, reading.at);
      },
      rememberOrganization: (accountId, organizationId) => {
        if (!setAccountOrganization(accountId, organizationId, o.oauthOpts)) return;
        o.logger.info(
          { accountId, organizationId },
          'recorded which Claude account this key belongs to',
        );
        // Two rows may now be seen to be one account, which changes where a turn can fail over to.
        this.#publish();
      },
      logger: o.logger,
    });
    o.lifecycle.own('bedrock sign-in', 'work', () => this.#signIn.stop());
    o.lifecycle.own('account usage', 'work', () => this.usage.stop());
  }

  /** Hand over what is built after the boot. Once. */
  attach(late: ClaudeAccountsLate): void {
    if (this.#late !== undefined) throw new Error('ClaudeAccounts: attach() called twice');
    this.#late = late;
  }

  /** Begin checking credentials: after `attach`, once the host can emit. */
  start(): void {
    // The mock backend has no credential to probe and no Anthropic to ask.
    if (this.#o.sdkBackend === 'real') {
      this.#signIn.start();
      this.usage.start();
    }
    const check = (): void => {
      void this.refreshCredentialState().catch((err: unknown) => {
        this.#o.logger.warn({ err }, 'credential check failed');
      });
    };
    check();
    const timer = setInterval(check, 60 * 60 * 1000);
    timer.unref();
    this.#o.lifecycle.own('credential check timer', 'work', () => clearInterval(timer));
  }

  #attached(): ClaudeAccountsLate {
    if (this.#late === undefined) throw new Error('ClaudeAccounts used before attach()');
    return this.#late;
  }

  #publish(): void {
    this.#attached().emit(this.buildReport());
  }

  #store(): Store | null {
    return readPatchStore(this.#o.oauthOpts);
  }

  #storedAccounts(): StoredAccount[] {
    return this.#store()?.accounts ?? [];
  }

  get credentialOk(): boolean {
    return this.#credentialOk;
  }

  /** Actually try the credential: a token that cannot be refreshed is not a working one. */
  async refreshCredentialState(): Promise<void> {
    // A host whose only accounts are on Bedrock has no token to resolve: its
    // active account is a profile, connected while it is signed in.
    const store = this.#store();
    const active = store?.accounts.find((a) => a.id === store.activeAccountId);
    const ok =
      active?.bedrock !== undefined
        ? !this.#signIn.signedOut(active.id)
        : (await this.resolveOAuth()).ok;
    if (ok === this.#credentialOk) return;
    this.#credentialOk = ok;
    this.#o.logger.info({ credentialOk: ok }, 'backend credential state changed');
    this.#publish();
    this.#attached().onCredentialState();
  }

  /** The AWS profiles this host has; a config it cannot read is logged and reported as none. */
  awsProfiles(): import('@patch/wire').AwsProfileInfo[] {
    try {
      return readAwsProfiles();
    } catch (err) {
      this.#o.logger.error(
        { err: (err as Error).message },
        'could not read the AWS profiles on this host',
      );
      return [];
    }
  }

  // ---- what surfaces see

  /**
   * The full `host.account` report: every stored account plus the top-level
   * fields mirroring the active one. `activeOverride` says what is true now
   * rather than waiting for the next credential check.
   */
  buildReport(
    activeOverride?: { connected: boolean },
    credentialError?: NonNullable<HostAccountEvent['credentialError']>,
  ): HostAccountEvent {
    return buildClaudeReport({
      hostId: this.#attached().hostId,
      store: this.#store() ?? { accounts: [], activeAccountId: null },
      connected: activeOverride?.connected ?? this.#credentialOk,
      credentialError,
      usageOf: (id) => this.usage.get(id),
      spent: this.#rotation.snapshot(),
      signInError: (id) => this.#signIn.error(id),
    });
  }

  heldAccounts(): Array<{ id: string; label: string }> {
    return this.#storedAccounts().map((a) => ({ id: a.id, label: a.label }));
  }

  label(accountId: string): string | undefined {
    return this.#storedAccounts().find((a) => a.id === accountId)?.label;
  }

  spent(accountId: string): { spent: boolean; until?: number } {
    if (!this.#rotation.isExhausted(accountId)) return { spent: false };
    const until = this.#rotation.exhaustedUntil(accountId);
    return { spent: true, ...(until !== undefined ? { until } : {}) };
  }

  /** The strategy and how many held keys are out, for a blocked chat's "all 3 accounts out". */
  routing(): AccountRouting | undefined {
    const store = this.#store();
    if (!store) return undefined;
    const out = store.accounts.filter((a) => this.#rotation.isExhausted(a.id));
    const next = out
      .map((a) => ({ label: a.label, at: this.#rotation.exhaustedUntil(a.id) }))
      .filter((r): r is { label: string; at: number } => r.at !== undefined)
      .sort((x, y) => x.at - y.at)[0];
    return {
      strategy: this.#attached().settings.accountStrategy.claude,
      accounts: store.accounts.length,
      exhausted: out.length,
      ...(next !== undefined
        ? { nextResetsAt: next.at, ...(next.label ? { nextLabel: next.label } : {}) }
        : {}),
    };
  }

  /**
   * What is actually true of the account a blocked turn ran on: the probe
   * first, the store second. Absent stays absent; an invented "session" is not
   * something a surface can act on. Overage is never the limit named: it is the
   * overflow that covers for the other two, and has a different remedy.
   */
  limitInfo(accountId: string): AccountLimitInfo {
    const windows = this.usage.get(accountId)?.reading.windows;
    const refusing = refusingRateLimitScope(windows);
    const window = refusing ? windows?.[refusing] : undefined;
    const estimated = refusing !== undefined && rejectedRateLimitScope(windows) === undefined;
    const overage = windows?.overage;
    const label = this.label(accountId);
    return {
      ...(label !== undefined ? { label } : {}),
      ...(refusing !== undefined ? { scope: refusing } : {}),
      ...(estimated ? { estimated: true as const } : {}),
      ...(window?.utilization !== undefined ? { utilization: window.utilization } : {}),
      ...(window?.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
      ...(overage?.status === 'rejected' ? { overageBlocked: true } : {}),
      ...(overage?.disabledReason !== undefined ? { overageReason: overage.disabledReason } : {}),
    };
  }

  // ---- routing

  #usageLimited(accountId: string): { limited?: { resetsAt?: number } } {
    const reading = this.usage.get(accountId)?.reading;
    if (reading?.blocked !== true) return {};
    const scope = refusingRateLimitScope(reading.windows);
    const resetsAt = scope !== undefined ? reading.windows[scope]?.resetsAt : undefined;
    return { limited: resetsAt !== undefined ? { resetsAt } : {} };
  }

  /**
   * The keys as failover sees them, and the route that orders them for one
   * question (spec/10 § Backend credentials — account strategy).
   */
  #claudeRoute(
    store: Store,
    preferredAccountId?: string,
    sessionAccountId?: string,
    anyAccount?: boolean,
  ): { accounts: FailoverAccount[]; route: RouteOptions } {
    const usage = this.usage;
    return {
      accounts: store.accounts.map((a) => ({
        id: a.id,
        // A Bedrock account has no credential: it can run while its profile is signed in.
        connected: a.bedrock !== undefined ? !this.#signIn.signedOut(a.id) : a.credential !== null,
        ...(a.auto !== undefined ? { auto: a.auto } : {}),
        ...(this.#atCap(a, Date.now()) ? { capped: true } : {}),
        ...this.#usageLimited(a.id),
        ...(a.credential?.organizationId !== undefined
          ? { organizationId: a.credential.organizationId }
          : {}),
      })),
      route: {
        strategy: this.#attached().settings.accountStrategy.claude,
        ...(preferredAccountId !== undefined ? { preferred: preferredAccountId } : {}),
        ...(preferredAccountId !== undefined &&
        this.#heldElsewhere.some((a) => a.id === preferredAccountId)
          ? { preferredHeldElsewhere: true }
          : {}),
        ...(sessionAccountId !== undefined ? { sessionAccount: sessionAccountId } : {}),
        // A lock is absolute: only the user's own "continue on another account"
        // for this turn (`anyAccount`) sets it aside.
        resumeOnAnyAccount: anyAccount === true,
        weekResetsAt: (id) => usage.get(id)?.reading.windows.week?.resetsAt,
        utilization: (id) => {
          const w = usage.get(id)?.reading.windows;
          const values = [w?.session?.utilization, w?.week?.utilization].filter(
            (v): v is number => v !== undefined,
          );
          return values.length ? Math.max(...values) : undefined;
        },
      },
    };
  }

  /** The route for a question about one chat: its own lock and any-account choice. */
  #routeForChat(
    store: Store,
    chatId: string | undefined,
  ): { accounts: FailoverAccount[]; route: RouteOptions } {
    const { daemon } = this.#attached();
    return this.#claudeRoute(
      store,
      chatId === undefined ? undefined : daemon.chatState.get(chatId)?.preferredAccountId,
      undefined,
      chatId === undefined ? undefined : daemon.accounts.runsOnAnyAccount(chatId),
    );
  }

  /**
   * A turn failed because `spentAccountId` is out of credit: record it, and name
   * the account to retry on, or none when every account is out.
   */
  failover(
    chatId: string,
    spentAccountId: string | undefined,
    message: string,
    limit?: { resetsAt?: number; kind?: string },
  ): string | undefined {
    const store = this.#store();
    if (!store) return undefined;
    // The key the turn actually ran on, never the chat's preference, which is only where its walk starts.
    const failed = spentAccountId;
    const { accounts, route } = this.#routeForChat(store, chatId);
    // A turn refused before it started, its account already known to be spent,
    // taught nothing new: the record and when it was made stay as they were.
    const alreadyKnown =
      failed !== undefined &&
      this.#rotation.isExhausted(failed) &&
      (limit?.resetsAt === undefined || limit.resetsAt === this.#rotation.exhaustedUntil(failed));
    if (failed !== undefined && !alreadyKnown) {
      // The failure's own reset instant first; the prose is parsed only for a
      // provider that states a reset in words and carries no structured field.
      const until = limit?.resetsAt ?? parseLimitResetsAt(message, Date.now());
      // Siblings sharing this account's organisation share its pool, so they
      // have nothing of their own left to try.
      const marked = this.#rotation.markExhaustedWithSiblings(
        accounts,
        failed,
        message.slice(0, 200),
        until,
        limit?.kind === 'billing_error' ? 'out' : 'limit',
      );
      if (marked.length > 1) {
        this.#o.logger.warn(
          { failed, alsoSidelined: marked.slice(1) },
          'account failover: the key that ran out shares a Claude account with others — they are the same pool, not a fallback',
        );
      }
      // A stated reset is armed here; an exhaustion with none is woken by a usage reading.
      this.#creditResume.arm();
      // The turn's error says only that it was refused; the probe says by which
      // window and until when, and works on an account too spent to run anything.
      void this.usage.refresh(failed, true);
    }
    // Peeked with the chat's own route, so it names where the re-run will start.
    const next = this.#rotation.usableAccount(accounts, route);
    if (next === undefined) {
      this.#o.logger.warn(
        {
          chatId,
          failed: failed ?? null,
          accounts: accounts.map((a) => a.id),
          sidelined: this.#rotation.snapshot(),
        },
        'account failover: every account is out of credit',
      );
    }
    this.#publish();
    return next;
  }

  /** Has this host nowhere to run a turn (for `chatId`, nowhere its lock allows)? No store: no. */
  hostOutOfCredit(chatId?: string): boolean {
    const store = this.#store();
    if (!store) return false;
    const { accounts, route } = this.#routeForChat(store, chatId);
    return this.#rotation.usableAccount(accounts, route) === undefined;
  }

  /**
   * The gate every turn goes through: the stored keys in order, the first with
   * credit. The account it settled on rides back on the result, which is the
   * only place the turn can learn which key it spent.
   */
  async resolveCredit(turn?: TurnAccountHint): Promise<OAuthCheckResult> {
    const store = this.#store();
    // No store wiring (the mock backend in tests): there is no key to name.
    if (!store || store.accounts.length === 0) return this.resolveOAuth();
    const { accounts, route } = this.#claudeRoute(
      store,
      turn?.preferredAccountId,
      turn?.sessionAccountId,
      turn?.anyAccount,
    );
    // Read before `startTurn`, which moves a round-robin on.
    const first = this.#rotation.order(accounts, route)[0]?.id;
    // Only a starting turn moves the rotation; a credential check peeks.
    const effective =
      turn !== undefined && turn.check !== true
        ? this.#rotation.startTurn(accounts, route)
        : this.#rotation.effectiveAccount(accounts, route);
    if (effective !== undefined && effective !== first) {
      this.#o.logger.info(
        {
          first: first ?? null,
          effective,
          strategy: route.strategy,
          sidelined: this.#rotation.snapshot(),
        },
        'account routing: the first key has no credit — running this turn on the next one',
      );
    }
    if (effective === undefined) {
      return refuseTurn({
        store,
        accounts,
        route,
        rotation: this.#rotation,
        heldElsewhere: this.#heldElsewhere,
        signInError: (id) => this.#signIn.error(id),
      });
    }
    const effectiveAccount = store.accounts.find((a) => a.id === effective);
    const bedrock = effectiveAccount !== undefined ? bedrockRunOf(effectiveAccount) : undefined;
    if (bedrock !== undefined) {
      return { ok: true, accessToken: '', accountId: bedrock.accountId, bedrock };
    }
    const result = await this.resolveOAuth(effective);
    return result.ok ? { ...result, accountId: effective } : result;
  }

  /** The one-shot walker's view of the accounts (`claudeOneShot.ts`). */
  oneShotDeps(): ClaudeOneShotDeps {
    return {
      accounts: () => this.#store()?.accounts ?? null,
      rotation: this.#rotation,
      route: (preferred) =>
        this.#claudeRoute(this.#store() ?? { accounts: [], activeAccountId: null }, preferred),
      resolveOAuth: (accountId) => this.resolveOAuth(accountId),
      probeBlocked: (accountId) =>
        rejectedRateLimitScope(this.usage.get(accountId)?.reading.windows) !== undefined,
      onMarked: () => this.#publish(),
      logger: this.#o.logger,
    };
  }

  // ---- credit coming back

  /** Probe every account and act at once on one that has credit again: a person asked, so believe it. */
  async refreshAndResume(): Promise<void> {
    await this.usage.refreshAll(true);
    this.#creditResume.resumeIfCreditReturned({ force: true });
  }

  /**
   * Re-arm after a restart. Exhaustion is in memory, so a restart forgot which
   * accounts are out and armed nothing; but every chat that failed on a limit
   * holds the provider's message, reset time included, in its persisted
   * `lastError`. The earliest reset still ahead is armed, without an account:
   * which key that chat spent is not on disk, and the probe says what each has.
   */
  armCreditRetryFromDisk(): void {
    const { daemon, metaStore } = this.#attached();
    const now = Date.now();
    let soonest: number | undefined;
    for (const state of daemon.chatState.list()) {
      const last = metaStore.read(state.chatId)?.lastError ?? state.lastError;
      if (!last || last.outOfCredit !== true) continue;
      const at = parseLimitResetsAt(last.message, last.at);
      if (at === undefined || at <= now) continue;
      if (soonest === undefined || at < soonest) soonest = at;
    }
    if (soonest === undefined) {
      // A chat parked across the restart whose reset has passed still needs a
      // look at what credit there is now; the reading resumes it.
      if (daemon.parks.hasCreditParks()) void this.usage.refreshAll(true);
      return;
    }
    void this.usage.refreshAll(true);
    this.#o.logger.info(
      { at: soonest },
      'credit retry: re-armed after restart from a failed chat on disk',
    );
    this.#creditResume.arm(soonest);
  }

  // ---- Bedrock caps (spec/10 § Spending caps)

  /** Is this Bedrock account at its cap, counting spend the server has not acknowledged? */
  #atCap(a: { id: string; bedrock?: SharedClaude[number]['bedrock'] }, now: number): boolean {
    return (
      a.bedrock !== undefined &&
      bedrockCappedWith(
        a.bedrock,
        pendingBedrockSpendUsd(this.#attached().outbox.pending(), a.id, now, a.bedrock.spendIds),
        now,
      )
    );
  }

  /** The Bedrock accounts as a capped account is limited until the first of next month, UTC; a raised cap is ready at once. */
  syncCaps(): void {
    const now = Date.now();
    let changed = false;
    let lifted = false;
    for (const a of this.#shared) {
      if (a.bedrock === undefined) continue;
      const capped = this.#atCap(a, now);
      // A refused turn re-records the account with its own words, which name
      // the cap; a record from before a restart is found by those words too.
      const marked =
        this.#capMarked.has(a.id) ||
        (this.#rotation
          .snapshot()
          .find((e) => e.accountId === a.id)
          ?.reason.includes(BEDROCK_CAP_REACHED) ??
          false);
      if (capped) this.#capMarked.add(a.id);
      else this.#capMarked.delete(a.id);
      if (capped && !marked) {
        this.#rotation.markExhausted(
          a.id,
          BEDROCK_CAP_REACHED,
          bedrockCapResetsAt(now),
          undefined,
          'limit',
        );
        changed = true;
      } else if (!capped && marked) {
        this.#rotation.clear(a.id);
        changed = true;
        lifted = true;
      }
    }
    if (!changed) return;
    this.#creditResume.arm();
    if (lifted) this.#creditResume.credentialChanged('a Bedrock cap was raised above its spend');
    this.#publish();
  }

  /** What a Bedrock account may still spend this month, counting spend the server has not acknowledged. */
  bedrockRemainingUsd(accountId: string): number | undefined {
    const a = this.#shared.find((x) => x.id === accountId);
    if (a?.bedrock === undefined) return undefined;
    const now = Date.now();
    const pending = pendingBedrockSpendUsd(
      this.#attached().outbox.pending(),
      a.id,
      now,
      a.bedrock.spendIds,
    );
    return a.bedrock.monthlyCapUsd - bedrockSpentThisMonth(a.bedrock, now) - pending;
  }

  // ---- the shared store

  /** Bedrock accounts held on another host: a chat locked to one is refused here, not moved. */
  noteHeldElsewhere(held: SettingsSnapshotEvent['claudeHeldElsewhere']): void {
    this.#heldElsewhere = held ?? [];
  }

  /** Take the shared settings' Claude accounts as this host's store. */
  applyShared(accounts: SharedClaude): void {
    const before = claudeAccountsIdentity(this.#storedAccounts());
    // The active account (what a check with no account resolves) is a token
    // account where there is one: a Bedrock profile has no token.
    const active = accounts.find((a) => a.bedrock === undefined) ?? accounts[0];
    writePatchStore({ accounts, activeAccountId: active?.id ?? null }, this.#o.oauthOpts);
    this.#shared = accounts;
    // A Bedrock account's spend moves with every turn; that alone is not new
    // keys, only (perhaps) a cap reached or lifted.
    if (claudeAccountsIdentity(accounts) !== before) {
      void this.#signIn.checkAll();
      // Every out-of-credit reading is about keys that may no longer be the
      // ones held, so it is dropped and read afresh.
      this.#rotation.clearAll();
      void this.usage.refreshAll(true);
      this.#creditResume.credentialChanged('shared accounts changed');
      void this.refreshCredentialState();
    }
    this.syncCaps();
  }

  // ---- credentials going to and from the server (spec/01 § Settings)

  /** Credentials refreshed here while running turns go up to the server, which sends them to every other host. */
  reportRefreshedCredentials(): void {
    if (this.#shared.length === 0) return;
    const { send, hostId } = this.#attached();
    for (const account of this.#storedAccounts()) {
      const shared = this.#shared.find((a) => a.id === account.id);
      if (!shared?.credential || !account.credential) continue;
      if (account.credential.accessToken === shared.credential.accessToken) continue;
      const credential = {
        ...shared.credential,
        accessToken: account.credential.accessToken,
        ...(account.credential.refreshToken
          ? { refreshToken: account.credential.refreshToken }
          : {}),
        ...(account.credential.expiresAt !== undefined
          ? { expiresAt: account.credential.expiresAt }
          : {}),
      };
      shared.credential = credential;
      send({
        type: 'settings.secret_update',
        hostId,
        update: { backendId: 'claude-code', accountId: account.id, credential },
      });
    }
  }

  /** Everything this host holds, for the one-off import into shared settings. */
  exportAccounts(): SharedClaude {
    return this.#storedAccounts().map((a) => ({
      id: a.id,
      label: a.label,
      credential: a.credential
        ? {
            accessToken: a.credential.accessToken,
            ...(a.credential.refreshToken ? { refreshToken: a.credential.refreshToken } : {}),
            ...(a.credential.expiresAt !== undefined ? { expiresAt: a.credential.expiresAt } : {}),
            ...(a.credential.email ? { email: a.credential.email } : {}),
            ...(a.credential.organizationId ? { organizationId: a.credential.organizationId } : {}),
          }
        : null,
    }));
  }

  /** The login Claude Code itself holds on this host, as a new shared account. */
  exportHostLogin(hostName: string): SharedClaude[number] {
    const legacy = loadLegacyClaudeOAuth(
      this.#o.claudeCredentialsPath !== undefined ? { path: this.#o.claudeCredentialsPath } : {},
    );
    return {
      id: randomUUID(),
      label: legacy.email ?? `Claude (${hostName})`,
      credential: {
        accessToken: legacy.accessToken,
        ...(legacy.refreshToken ? { refreshToken: legacy.refreshToken } : {}),
        ...(legacy.expiresAt !== undefined ? { expiresAt: legacy.expiresAt } : {}),
        ...(legacy.email ? { email: legacy.email } : {}),
      },
    };
  }
}
