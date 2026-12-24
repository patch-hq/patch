// The host's Claude accounts: stored keys, which a turn may run on, what each has spent. `attach` supplies the late services.

import type { Logger } from 'pino';
import {
  readPatchStore,
  setAccountOrganization,
  writePatchStore,
  type LoadClaudeOAuthOptions,
} from '@patch/auth';
import type { ClaudeUsageReading } from '@patch/auth';
import {
  rateLimitWindowBlocks,
  type HostAccountEvent,
  type SettingsSnapshotEvent,
  type HeldCredentials,
  type WireEvent,
} from '@patch/wire';
import { AccountUsageTracker } from '../accountUsage.js';
import {
  BedrockSignIn,
  bedrockRunOf,
  checkAwsProfile,
  claudeAccountsIdentity,
  readAwsProfiles,
} from '../bedrockAccounts.js';
import type { HostLifecycle } from '../hostLifecycle.js';
import type { HostSettings } from '../hostSettings.js';
import type { Outbox } from '../outbox.js';
import type { AccountLimitInfo, CredentialResult } from '../providerAdapters.js';
import { makeResolveOAuth } from '../registration.js';
import type { HeldAccount } from './accountChoice.js';
import type { AccountState } from './accountState.js';
import { BedrockCaps } from './claudeCaps.js';
import { claudeHeldAccounts, claudeLimitInfo } from './claudeHeld.js';
import {
  CredentialUnanswered,
  type CredentialBroker,
  type CredentialUse,
} from '../credentialBroker.js';
import { buildClaudeReport } from './claudeReport.js';

type Store = NonNullable<ReturnType<typeof readPatchStore>>;
type StoredAccount = Store['accounts'][number];
type SharedClaude = HeldCredentials['claude'];

export interface ClaudeAccountsOptions {
  logger: Logger;
  lifecycle: Pick<HostLifecycle, 'own'>;
  oauthOpts: LoadClaudeOAuthOptions;
  state: AccountState;
  sdkBackend: 'mock' | 'real';
  claudeCredentialsPath: string | undefined;
  /** Whether the boot credential check found no error. */
  credentialOk: boolean;
}

/** The services built after the boot, handed over once by `attach`. */
export interface ClaudeAccountsLate {
  hostId: string;
  outbox: Pick<Outbox, 'pending'>;
  settings: Pick<HostSettings, 'accountStrategy'>;
  /** To every surface. */
  emit: (event: WireEvent) => void;
  /** To the server only. */
  send: (event: WireEvent) => void;
  /** The backend credential state changed: the host description says so too. */
  onCredentialState: () => void;
}

export class ClaudeAccounts {
  readonly ledger: AccountState['ledger'];
  readonly #caps: BedrockCaps;
  readonly usage: AccountUsageTracker;
  readonly #signIn: BedrockSignIn;
  readonly #localOAuth: ReturnType<typeof makeResolveOAuth>;
  #broker: CredentialBroker | undefined;
  readonly #o: ClaudeAccountsOptions;
  #late: ClaudeAccountsLate | undefined;
  #credentialOk: boolean;
  #shared: SharedClaude = [];
  #heldElsewhere: NonNullable<SettingsSnapshotEvent['claudeHeldElsewhere']> = [];

  constructor(o: ClaudeAccountsOptions) {
    this.#o = o;
    this.#credentialOk = o.credentialOk;
    this.ledger = o.state.ledger;
    this.#caps = new BedrockCaps(this.ledger, () => this.#attached().outbox.pending());
    this.ledger.onChange((ids) => {
      const mine = new Set(this.#storedAccounts().map((a) => a.id));
      if (ids.some((id) => mine.has(id))) this.#publish();
    });
    this.#localOAuth = makeResolveOAuth({
      sdkBackend: o.sdkBackend,
      logger: o.logger,
      ...(o.claudeCredentialsPath !== undefined
        ? { claudeCredentialsPath: o.claudeCredentialsPath }
        : {}),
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
        // The server probes an account it holds (spec/10 § Usage).
        if (this.#heldOn(accountId)) return undefined;
        const resolved = await this.resolveOAuth(accountId);
        return resolved.ok ? resolved.accessToken : undefined;
      },
      onChange: () => {
        this.#markBlocked();
        this.#publish();
      },
      onReading: (accountId, reading) => this.#reading(accountId, reading),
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

  /** Where the accounts the server holds get their credential. Once, before the link starts. */
  attachBroker(broker: CredentialBroker): void {
    this.#broker = broker;
  }

  /** The stored account `accountId` names (the default one when unnamed), when the server holds it. */
  #heldOn(accountId: string | undefined): StoredAccount | undefined {
    const store = this.#store();
    const id = accountId ?? store?.activeAccountId;
    const account = store?.accounts.find((a) => a.id === id);
    return account?.held ? account : undefined;
  }

  /**
   * The token one piece of work runs on: asked of the server for an account it
   * holds, else read from this host's own login (a host with no accounts).
   */
  readonly resolveOAuth = async (
    accountId?: string,
    use?: Partial<CredentialUse>,
  ): Promise<
    | { ok: true; accessToken: string; expiresAt?: number }
    | { ok: false; reason: string; unanswered?: true }
  > => {
    const account = this.#o.sdkBackend === 'real' ? this.#heldOn(accountId) : undefined;
    if (!account) return this.#localOAuth(accountId);
    if (!this.#broker) throw new Error('ClaudeAccounts used before attachBroker()');
    try {
      const { value } = await this.#broker.get('claude', account.id, { purpose: 'turn', ...use });
      return { ok: true, accessToken: value };
    } catch (err) {
      return {
        ok: false,
        reason: `${account.label}: ${(err as Error).message}`,
        ...(err instanceof CredentialUnanswered ? { unanswered: true as const } : {}),
      };
    }
  };

  /** Whether the default login is usable, without asking the server for a token. */
  async checkLogin(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return this.#heldOn(undefined) ? { ok: true } : this.#localOAuth();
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
    const store = this.#store();
    const active = store?.accounts.find((a) => a.id === store.activeAccountId);
    const ok =
      active?.bedrock !== undefined
        ? !this.#signIn.signedOut(active.id)
        : // The server says whether an account it holds is signed in; asking for its token would not add to that.
          this.#heldOn(active?.id) !== undefined || (await this.#localOAuth()).ok;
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
      spent: this.ledger.entries(),
      signInError: (id) => this.#signIn.error(id),
      startsOn: this.#startsOn(),
    });
  }

  /** Where an Automatic chat's next turn would run, by the chooser's own answer. */
  #startsOn(): string | undefined {
    if (!this.hasAccounts) return undefined;
    const choice = this.#o.state.chooser.choose({ scope: 'claude' });
    return 'account' in choice ? choice.account.id : undefined;
  }

  credentialedIds(): string[] {
    return this.#storedAccounts()
      .filter((a) => a.credential !== null || a.held !== undefined)
      .map((a) => a.id);
  }

  label(accountId: string): string | undefined {
    return this.#storedAccounts().find((a) => a.id === accountId)?.label;
  }

  /** Why a chat pinned to this account cannot run here, when it is a Bedrock account held on another host. */
  elsewhere(accountId: string): string | undefined {
    const label = this.#heldElsewhere.find((a) => a.id === accountId)?.label;
    return label === undefined
      ? undefined
      : `This chat is set to ${label}, an Amazon Bedrock account on another host, so it cannot run here. Choose another account for the chat.`;
  }

  /** The accounts as the chooser sees them. */
  held(): HeldAccount[] {
    return claudeHeldAccounts(this.#storedAccounts(), this.usage, this.#signIn);
  }

  limitInfo(accountId: string): AccountLimitInfo {
    return claudeLimitInfo(this.usage, this.label(accountId), accountId);
  }

  // ---- routing

  /** The credential of the account the chooser picked (spec/10 § Choosing an account). */
  async credentialOf(
    account: HeldAccount,
    use?: Partial<CredentialUse>,
  ): Promise<CredentialResult> {
    const stored = this.#storedAccounts().find((a) => a.id === account.id);
    const bedrock = stored !== undefined ? bedrockRunOf(stored) : undefined;
    if (bedrock !== undefined) {
      return { ok: true, accessToken: '', accountId: bedrock.accountId, bedrock };
    }
    const result = await this.resolveOAuth(account.id, use);
    return result.ok ? { ...result, accountId: account.id } : result;
  }

  /** A host with no stored accounts (the mock backend in tests) runs on the store's default login. */
  get hasAccounts(): boolean {
    return this.#storedAccounts().length > 0;
  }

  /** A turn was refused on this account: its reset and window are the probe's to say, and it works on an account too spent to run anything. */
  refused(accountId: string): void {
    if (this.#heldOn(accountId)) this.#probeOnServer(accountId);
    else void this.usage.refresh(accountId, true);
  }

  #probeOnServer(accountId?: string): void {
    const { send, hostId } = this.#attached();
    send({
      type: 'credential.usage_probe',
      hostId,
      ...(accountId !== undefined ? { accountId } : {}),
    });
  }

  /** A window a turn saw rejected blocks its account before any probe says so. */
  #markBlocked(): void {
    for (const a of this.#storedAccounts()) {
      const reading = this.usage.get(a.id)?.reading;
      if (reading?.blocked) this.#reading(a.id, reading);
    }
  }

  /** A reading is the account's own word on credit: blocked marks it, credit lifts what it is later than. */
  #reading(accountId: string, reading: ClaudeUsageReading): void {
    // The probe measures the two windows and Anthropic's overall verdict; the model-credit pool is not among them.
    let overall = reading.blocked;
    for (const pool of ['session', 'week'] as const) {
      const window = reading.windows[pool];
      if (!rateLimitWindowBlocks(pool, window, reading.at)) {
        this.ledger.creditSeen(accountId, reading.at, [pool]);
        continue;
      }
      overall = false;
      this.ledger.mark(accountId, {
        kind: 'limit',
        source: 'reading',
        pool,
        reason: `a usage reading shows the ${pool} window at its limit`,
        ...(window?.resetsAt !== undefined ? { until: window.resetsAt } : {}),
      });
    }
    if (overall) {
      this.ledger.mark(accountId, {
        kind: 'limit',
        source: 'reading',
        reason: 'a usage reading shows the account blocked',
      });
    } else {
      this.ledger.creditSeen(accountId, reading.at, ['unscoped']);
    }
  }

  // ---- credit coming back

  /** Probe every account: a person asked, so believe the readings, and tell the chats stopped for credit. */
  async refreshAndOfferContinue(): Promise<void> {
    this.#probeOnServer();
    await this.usage.refreshAll(true);
  }

  // ---- Bedrock caps (spec/10 § Spending caps)

  syncCaps(): void {
    this.#caps.sync(this.#shared);
  }

  bedrockRemainingUsd(accountId: string): number | undefined {
    const a = this.#shared.find((x) => x.id === accountId);
    return a === undefined ? undefined : this.#caps.remainingUsd(a);
  }

  // ---- the shared store

  /** Bedrock accounts held on another host: a chat locked to one is refused here, not moved. */
  noteHeldElsewhere(held: SettingsSnapshotEvent['claudeHeldElsewhere']): void {
    this.#heldElsewhere = held ?? [];
  }

  /**
   * Take the shared settings' Claude accounts as this host's store. It holds no
   * credential, so writing it removes any an earlier version left in the file.
   */
  applyShared(accounts: SharedClaude): void {
    const before = claudeAccountsIdentity(this.#storedAccounts());
    const active = accounts.find((a) => a.bedrock === undefined) ?? accounts[0];
    writePatchStore(
      {
        accounts: accounts.map((a) => ({
          id: a.id,
          label: a.label,
          credential: null,
          ...(a.auto !== undefined ? { auto: a.auto } : {}),
          ...(a.bedrock ? { bedrock: a.bedrock } : {}),
          ...(a.connected && !a.bedrock
            ? {
                held: {
                  apiKey: a.apiKey,
                  ...(a.organizationId ? { organizationId: a.organizationId } : {}),
                  ...(a.email ? { email: a.email } : {}),
                  ...(a.rev ? { rev: a.rev } : {}),
                },
              }
            : {}),
        })),
        activeAccountId: active?.id ?? null,
      },
      this.#o.oauthOpts,
    );
    this.#shared = accounts;
    if (claudeAccountsIdentity(this.#storedAccounts()) !== before) {
      void this.#signIn.checkAll();
      this.ledger.clearAll();
      void this.usage.refreshAll(true);
      void this.refreshCredentialState();
    }
    this.syncCaps();
  }
}
