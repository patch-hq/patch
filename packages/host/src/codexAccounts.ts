import { codexIdentity } from './codexIdentity.js';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { CodexRuntime } from './codexRuntime.js';
import type {
  HeldCredentials,
  HostAccountEvent,
  HostBackendAddAccountEvent,
  SharedCodexAccount,
} from '@patch/wire';
import { codexKeyringUser, readCodexAuth } from './sharedSettings.js';
import type { CredentialBroker } from './credentialBroker.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { HeldAccount } from './accounts/accountChoice.js';
import type { AccountLedger } from './accounts/ledger.js';
import { recordRefusal } from './accounts/refusal.js';
import { refusalField } from './accounts/refusalReport.js';
import type { LimitFacts } from './providers/claude/limits.js';
import { CodexClient, type CodexRunner, type RpcObject } from './codexClient.js';
import type { Logger } from 'pino';

export const CODEX_BACKEND_ID = 'codex';
export const NO_API_KEY_MESSAGE =
  'No available OpenAI API key. Add one in Settings and explicitly select an OpenAI API model.';
export const isCodexModel = (model?: string): boolean => model?.startsWith('openai/') === true;
/**
 * Backstop only. Codex's device code lives 15 minutes and Codex itself reports
 * its expiry through `account/login/completed`; giving up any sooner throws
 * away an approval made in the code's last minutes.
 */
export const CODEX_LOGIN_DEADLINE_MS = 16 * 60_000;
type CodexWindowKey = 'session' | 'week';
export interface CodexRawWindow {
  usedPercent: number;
  /** ms-epoch, exactly as OpenAI stated it. */
  resetsAt?: number;
}

/** Below this, OpenAI's reset instant is treated as unanchored if it moves between readings. */
const CODEX_UNANCHORED_PERCENT = 5;

/**
 * The windows exactly as OpenAI reported them. Which window is which comes
 * from its own length, not its position: a plan with only a weekly limit
 * reports that week as `primary`.
 */
function isoOrUndefined(at: number | undefined): string | undefined {
  return at === undefined ? undefined : new Date(at).toISOString();
}

export function codexRawWindows(
  result: RpcObject,
): Partial<Record<CodexWindowKey, CodexRawWindow>> {
  const limits = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  const out: Partial<Record<CodexWindowKey, CodexRawWindow>> = {};
  for (const value of [limits?.primary, limits?.secondary]) {
    if (!value || typeof value.usedPercent !== 'number') continue;
    if (typeof value.windowDurationMins !== 'number') continue;
    const key = value.windowDurationMins <= 24 * 60 ? 'session' : 'week';
    out[key] = {
      usedPercent: value.usedPercent,
      ...(typeof value.resetsAt === 'number' ? { resetsAt: value.resetsAt * 1000 } : {}),
    };
  }
  return out;
}

export function codexUsage(
  result: RpcObject,
  at: number,
  previous?: Partial<Record<CodexWindowKey, CodexRawWindow>>,
): HostAccountEvent['usage'] {
  const raw = codexRawWindows(result);
  if (!raw.session && !raw.week) return undefined;
  const usage: NonNullable<HostAccountEvent['usage']> = { at };
  for (const key of ['session', 'week'] as const) {
    const value = raw[key];
    if (!value) continue;
    // Near zero, nothing has anchored the window and OpenAI's resetsAt slides:
    // at 0% it is exactly "now + the full window", and at a percent or two it
    // has been seen to move between readings. Kept, it reads as a date that
    // keeps changing. Dropped when the window is empty, or when it is nearly
    // empty and the instant moved since the last reading; once usage anchors
    // it (or it holds still) the date is shown.
    const before = previous?.[key];
    const sliding =
      value.usedPercent < CODEX_UNANCHORED_PERCENT &&
      before !== undefined &&
      before.usedPercent < CODEX_UNANCHORED_PERCENT &&
      before.resetsAt !== value.resetsAt;
    usage[key] = {
      status: value.usedPercent >= 100 ? 'rejected' : 'allowed',
      utilization: Math.min(1, Math.max(0, value.usedPercent / 100)),
      ...(value.resetsAt !== undefined && value.usedPercent > 0 && !sliding
        ? { resetsAt: value.resetsAt }
        : {}),
    };
  }
  return usage;
}
interface Account {
  id: string;
  label: string;
  connected: boolean;
  /** Out of the order when false (spec/10 § Choosing an account). */
  auto?: boolean;
  /** The previous reading as OpenAI stated it, to tell a sliding reset from a fixed one. */
  lastRaw?: Partial<Record<CodexWindowKey, CodexRawWindow>>;
  home: string;
  /**
   * Where the login is. `server` for every account the server sent: this host
   * holds none of it and asks as it starts a process (spec/10 § Credentials on a
   * host). `file` while a sign-in run here is on its way to the server.
   * `keyring` / `existing` only for a login this host held before settings were
   * shared, until its snapshot replaces it.
   */
  store: 'server' | 'file' | 'keyring' | 'existing';
  /** Changes when the account is signed in again. */
  rev?: string;
  kind: 'chatgpt' | 'apiKey';
  email?: string;
  usage?: HostAccountEvent['usage'];
  error?: string;
  identity?: string;
  /** The login was refused as expired: not used again until it is signed in again. */
  expired?: boolean;
}

export const SIGN_IN_EXPIRED_MESSAGE = 'Sign-in expired. Sign in again in Settings.';
/** Codex reports a refused login as a 401 with `token_expired`. */
export const isTokenExpired = (message: string): boolean =>
  /token_expired|authentication token is expired/i.test(message);

/**
 * The Codex logins this host runs turns on. The list is the server's (spec/01 §
 * Settings): `applyShared` replaces it from each snapshot, and a login made or
 * refreshed here is sent up rather than kept.
 */
export class CodexAccounts {
  private accounts: Account[] = [];
  /** A sign-in's own process, until the server's account replaces it. */
  private clients = new Map<string, CodexClient>();
  /** Chats' processes, and the account each runs on. */
  private processClients = new Map<CodexClient, string | undefined>();
  private broker: CredentialBroker | undefined;
  private login: HostAccountEvent['login'];
  private pending:
    | {
        account: Account;
        client: CodexClient;
        loginId?: string;
        unsubscribe: () => void;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private file: string;
  readonly runtime: CodexRuntime;
  constructor(
    private readonly opts: {
      root: string;
      hostId: string;
      onChange: () => void;
      executable?: string;
      logger?: Logger;
      loginDeadlineMs?: number;
      ledger: AccountLedger;
      /** A sign-in run on this host completed: the login goes to the server. */
      onSignedIn?: (requestId: string, account: SharedCodexAccount) => void;
      /** Remove Codex's keyring entry for a home (tests). */
      deleteKeyring?: (user: string) => Promise<void>;
    },
  ) {
    this.runtime = new CodexRuntime(join(dirname(opts.root), 'backends/codex'), undefined, () =>
      opts.onChange(),
    );
    mkdirSync(opts.root, { recursive: true, mode: 0o700 });
    this.file = join(opts.root, 'accounts.json');
    if (existsSync(this.file)) {
      const stored: (Omit<Account, 'store'> & { store?: Account['store'] })[] = JSON.parse(
        readFileSync(this.file, 'utf8'),
      );
      this.accounts = stored.map((a) => ({
        ...a,
        store: a.store ?? 'keyring',
        // An account the server holds is signed in when the server last said so.
        connected: a.store === 'server' && a.connected === true,
      }));
    }
    opts.ledger.onChange((ids) => {
      if (ids.some((id) => this.accounts.some((a) => a.id === id))) opts.onChange();
    });
  }
  private save(): void {
    const metadata = this.accounts.map(
      ({ id, label, home, store, kind, email, identity, connected, rev }) => ({
        id,
        label,
        home,
        store,
        kind,
        email,
        identity,
        connected,
        rev,
      }),
    );
    writeFileSync(this.file + '.new', JSON.stringify(metadata), { mode: 0o600 });
    renameSync(this.file + '.new', this.file);
  }
  private stderrLogger(accountId: string): ((line: string) => void) | undefined {
    const logger = this.opts.logger;
    return logger ? (line) => logger.warn({ accountId, codex: line }, 'codex: stderr') : undefined;
  }
  /** Where the accounts the server holds get their credential. Once, before the link starts. */
  attachBroker(broker: CredentialBroker): void {
    this.broker = broker;
  }

  /** How a process of `account` signs in: from the server, asked as it starts. */
  private signIn(account: Account): {
    externalAuth?: (
      refused?: boolean,
    ) => Promise<{ accessToken: string; chatgptAccountId: string }>;
    apiKey?: () => Promise<string>;
  } {
    if (account.store !== 'server') return {};
    const ask = (refused?: boolean) => {
      if (!this.broker) throw new Error('CodexAccounts used before attachBroker()');
      return this.broker.get('codex', account.id, {
        purpose: 'codex process',
        ...(refused ? { renew: true } : {}),
      });
    };
    if (account.kind === 'apiKey') return { apiKey: async () => (await ask()).value };
    return {
      externalAuth: async (refused) => {
        const { value, chatgptAccountId } = await ask(refused);
        if (!chatgptAccountId) throw new Error('The server sent no ChatGPT account id');
        return { accessToken: value, chatgptAccountId };
      },
    };
  }

  private async openClient(
    account: Account,
    runner?: CodexRunner,
    env: Record<string, string> = {},
    config?: string[],
  ): Promise<CodexClient> {
    const client = new CodexClient({
      executable: this.opts.executable ?? (await this.runtime.ensure()),
      home: account.home,
      credentialStore: account.store === 'server' ? 'ephemeral' : account.store,
      ...this.signIn(account),
      env,
      ...(config !== undefined ? { config } : {}),
      onStderr: this.stderrLogger(account.id),
      ...runner,
    });
    try {
      await client.start();
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }
  report(): HostAccountEvent {
    const chatgpt = this.accounts.filter((a) => a.connected && a.kind === 'chatgpt');
    const first =
      chatgpt.find((a) => this.opts.ledger.get(a.id) === undefined) ??
      chatgpt[0] ??
      this.accounts.find((a) => a.connected);
    return {
      type: 'host.account',
      hostId: this.opts.hostId,
      backendId: CODEX_BACKEND_ID,
      connected: Boolean(first),
      accountEmail: first?.email ?? null,
      ...(first ? { activeAccountId: first.id } : {}),
      ...(first?.usage ? { usage: first.usage } : {}),
      ...(this.login ? { login: this.login } : {}),
      accounts: this.accounts.map((a) => ({
        id: a.id,
        label: a.label,
        kind: a.kind,
        connected: a.connected,
        accountEmail: a.email ?? null,
        ...(a.error ? { error: a.error } : {}),
        ...(a.expired ? { needsSignIn: true } : {}),
        ...(a.usage ? { usage: a.usage } : {}),
        ...refusalField(this.opts.ledger.get(a.id)),
      })),
    };
  }
  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => {
      void this.refresh();
    }, 10 * 60_000);
    this.timer.unref();
  }
  /**
   * Read usage for the accounts a process is already running on. An idle account
   * is not read: that would mean fetching its credential for no turn, so its
   * figures keep the time they were taken.
   */
  async refresh(): Promise<void> {
    for (const account of this.accounts) {
      if (account.kind !== 'chatgpt' || account.expired) continue;
      const running = [...this.processClients].find(
        ([client, id]) => id === account.id && client.alive,
      );
      if (running) await this.readUsage(account, running[0]);
    }
    this.opts.onChange();
  }

  private async readUsage(account: Account, client: CodexClient): Promise<void> {
    try {
      const result = await client.request('account/rateLimits/read');
      delete account.error;
      const now = Date.now();
      const raw = codexRawWindows(result);
      // Every reading, with the reset instant as ISO text, so a date that
      // moves can be traced to OpenAI or to patch from the log alone.
      this.opts.logger?.info(
        {
          accountId: account.id,
          session: raw.session?.usedPercent,
          sessionResetsAt: isoOrUndefined(raw.session?.resetsAt),
          week: raw.week?.usedPercent,
          weekResetsAt: isoOrUndefined(raw.week?.resetsAt),
        },
        'codex usage reading',
      );
      const usage = codexUsage(result, now, account.lastRaw);
      account.lastRaw = raw;
      account.usage = usage;
      this.noteReading(account, usage, now);
    } catch (error) {
      const message = (error as Error).message;
      if (isTokenExpired(message)) await this.markExpired(account, message);
      else
        this.opts.logger?.warn(
          { accountId: account.id, err: message },
          'codex usage reading failed, keeping the last known usage',
        );
    }
  }
  /** Stop using a refused login: no process, one log line, flagged for the UI and a notification. */
  private async markExpired(account: Account, message: string): Promise<void> {
    account.connected = false;
    account.error = SIGN_IN_EXPIRED_MESSAGE;
    await this.closeClient(account.id);
    account.expired = true;
    this.opts.logger?.error(
      { accountId: account.id, err: message },
      'codex: sign-in expired, account paused until signed in again',
    );
  }
  async add(event: HostBackendAddAccountEvent): Promise<void> {
    const requestId = event.requestId ?? randomUUID();
    if (event.authMethod === 'cancel') {
      await this.cancel();
      return;
    }
    if (this.pending || this.login?.status === 'pending')
      throw new Error('A ChatGPT sign-in is already in progress on this host');
    // A ChatGPT sign-in is the one account change that has to run on a host:
    // Codex does the device flow. Its login is the account's, so it is stored
    // to a file and sent to the server (spec/01 § Settings); an API key and an
    // existing login are added through the server instead.
    const id = randomUUID();
    const account: Account = {
      id,
      label: event.label ?? 'ChatGPT',
      home: join(this.opts.root, id),
      store: 'file',
      kind: 'chatgpt',
      connected: false,
    };
    this.login = { requestId, status: 'pending' };
    this.opts.logger?.info(
      { requestId, authMethod: event.authMethod, accountId: account.id },
      'codex: sign-in started',
    );
    this.opts.onChange();
    let client: CodexClient;
    try {
      client = await this.openClient(account);
      this.clients.set(account.id, client);
    } catch (e) {
      this.login = { requestId, status: 'failed', error: (e as Error).message };
      this.opts.logger?.error(
        { requestId, err: (e as Error).message },
        'codex: sign-in failed to start Codex',
      );
      this.opts.onChange();
      return;
    }
    if (this.login?.status !== 'pending') {
      this.clients.delete(account.id);
      await client.close();
      return;
    }
    let finishing = false;
    const finish = async (success: boolean, error?: string): Promise<void> => {
      if (finishing || this.login?.requestId !== requestId || this.login.status !== 'pending') {
        this.opts.logger?.warn(
          { requestId, success, err: error, finishing, current: this.login },
          'codex: sign-in result ignored',
        );
        return;
      }
      finishing = true;
      if (success) {
        try {
          const result = await client.request('account/read', { refreshToken: false });
          if (!result.account) throw new Error('Codex completed sign-in without an account');
          const identity = await codexIdentity(account.home, true);
          const duplicate = identity
            ? this.accounts.find((a) => a.identity === identity)
            : undefined;
          if (duplicate?.connected)
            throw new Error(`This ChatGPT credit pool is already connected as ${duplicate.label}`);
          if (identity) account.identity = identity;
          account.connected = true;
          if (result.account.email) {
            account.email = result.account.email;
            if (!event.label) account.label = result.account.email;
          }
          if (duplicate) {
            // Reauthentication repairs the same credit source. Keep references
            // from saved chats and the user's priority/label intact.
            const temporaryId = account.id;
            const oldClient = this.clients.get(duplicate.id);
            await oldClient?.close();
            this.clients.delete(temporaryId);
            account.id = duplicate.id;
            account.label = event.label ?? duplicate.label;
            this.clients.set(account.id, client);
            this.accounts[this.accounts.indexOf(duplicate)] = account;
          } else {
            this.accounts.push(account);
          }
          this.save();
          const authJson = await readCodexAuth(account.home);
          if (!authJson) throw new Error('Codex signed in but wrote no auth.json');
          this.opts.onSignedIn?.(requestId, {
            id: account.id,
            label: account.label,
            kind: account.kind,
            ...(account.email ? { email: account.email } : {}),
            ...(account.identity ? { identity: account.identity } : {}),
            authJson,
          });
        } catch (e) {
          success = false;
          error = (e as Error).message;
        }
      }
      this.login = {
        requestId,
        status: success ? 'complete' : 'failed',
        ...(error ? { error } : {}),
      };
      if (success)
        this.opts.logger?.info({ requestId, accountId: account.id }, 'codex: sign-in complete');
      else this.opts.logger?.error({ requestId, err: error }, 'codex: sign-in failed');
      if (this.pending) {
        clearTimeout(this.pending.timer);
        this.pending.unsubscribe();
        this.pending = undefined;
      }
      if (!success) {
        if (client.alive) {
          try {
            await client.request('account/logout');
          } catch {
            /* The failed connection is closed below. */
          }
        }
        this.clients.delete(account.id);
        await client.close();
      }
      this.opts.onChange();
    };
    // Codex sends login/completed BEFORE its auth manager reloads the new
    // credential, and account/updated after (app-server account_processor.rs).
    // Reading the account on login/completed finds none, so a successful
    // sign-in only finishes once account/updated reports it loaded.
    let signedIn = false;
    const unsubscribe = client.subscribe((msg) => {
      if (msg.method === 'account/login/completed') {
        this.opts.logger?.info(
          {
            requestId,
            loginId: msg.params.loginId,
            success: msg.params.success,
            err: msg.params.error,
          },
          'codex: login completed notification',
        );
        if (msg.params.success === true) signedIn = true;
        else void finish(false, msg.params.error ?? 'Codex reported the sign-in failed');
      }
      if (msg.method === 'account/updated' && signedIn) {
        this.opts.logger?.info(
          { requestId, authMode: msg.params.authMode },
          'codex: account updated notification',
        );
        if (msg.params.authMode) void finish(true);
        else void finish(false, 'Codex completed sign-in but loaded no account');
      }
      if (msg.method === 'patch/processFailed') void finish(false, msg.params.message);
      if (msg.id !== undefined) client.respond(msg.id, undefined, 'No turn is running');
    });
    const timer = setTimeout(() => {
      // The sign-in is already reported expired before Codex is told; a Codex
      // that dies or is closed before answering must not become an unhandled
      // rejection in the host.
      this.cancel('Sign-in expired. Start again.').catch((e: Error) =>
        this.opts.logger?.error({ err: e.message }, 'codex: expired sign-in cancel failed'),
      );
    }, this.opts.loginDeadlineMs ?? CODEX_LOGIN_DEADLINE_MS);
    this.pending = { account, client, unsubscribe, timer };
    try {
      const result = await client.request('account/login/start', {
        type: event.authMethod === 'browser' ? 'chatgpt' : 'chatgptDeviceCode',
      });
      if (this.pending) this.pending.loginId = result.loginId;
      this.opts.logger?.info(
        { requestId, loginId: result.loginId },
        'codex: sign-in awaiting approval',
      );
      if (this.login?.status === 'pending')
        this.login = {
          requestId,
          status: 'pending',
          url: result.authUrl ?? result.verificationUrl,
          ...(result.userCode ? { code: result.userCode } : {}),
        };
      this.opts.onChange();
    } catch (e) {
      await finish(false, (e as Error).message);
    }
  }
  async cancel(error?: string): Promise<void> {
    const pending = this.pending;
    if (!pending) {
      if (this.login?.status === 'pending') {
        this.login = { requestId: this.login.requestId, status: 'cancelled' };
        this.opts.onChange();
      }
      return;
    }
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.unsubscribe();
    if (error) this.opts.logger?.error({ err: error }, 'codex: sign-in abandoned');
    else this.opts.logger?.info('codex: sign-in cancelled');
    if (this.login)
      this.login = {
        requestId: this.login.requestId,
        status: error ? 'failed' : 'cancelled',
        ...(error ? { error } : {}),
      };
    try {
      if (pending.loginId)
        await pending.client.request('account/login/cancel', { loginId: pending.loginId });
    } finally {
      this.clients.delete(pending.account.id);
      await pending.client.close();
      this.opts.onChange();
    }
  }
  /**
   * Replace the list with the server's (spec/01 § Settings). Any login this host
   * still has on disk or in the keyring is removed: the server holds them.
   */
  async applyShared(shared: HeldCredentials['codex']): Promise<void> {
    const previous = new Map(this.accounts.map((a) => [a.id, a]));
    const next: Account[] = [];
    const failed: string[] = [];
    const remove = async (account: Pick<Account, 'home' | 'store' | 'label'>): Promise<void> => {
      // `existing` is the person's own Codex login, which is not ours to delete.
      if (account.store === 'existing') return;
      try {
        await this.removeLogin(account);
      } catch (err) {
        failed.push(`${account.label}: ${(err as Error).message}`);
      }
    };
    for (const s of shared) {
      const before = previous.get(s.id);
      const home = join(this.opts.root, s.id);
      const changed = before !== undefined && (before.store !== 'server' || before.rev !== s.rev);
      if (before && before.store !== 'server') await remove(before);
      await remove({ home, store: 'file', label: s.label });
      if (changed || !s.connected) await this.closeClient(s.id);
      next.push({
        id: s.id,
        label: s.label,
        home,
        store: 'server',
        kind: s.kind,
        ...(s.rev !== undefined ? { rev: s.rev } : {}),
        ...(s.auto !== undefined ? { auto: s.auto } : {}),
        ...(s.email ? { email: s.email } : {}),
        ...(s.identity ? { identity: s.identity } : {}),
        // A disconnected account stays listed and resolves nothing.
        connected: s.connected && !(before?.expired && !changed),
        ...(before?.usage ? { usage: before.usage } : {}),
        ...(!s.connected ? { error: 'Disconnected' } : {}),
        ...(s.connected && before?.expired && !changed
          ? { expired: true, error: SIGN_IN_EXPIRED_MESSAGE }
          : {}),
      });
    }
    for (const [id, account] of previous) {
      if (next.some((a) => a.id === id)) continue;
      await this.closeClient(id);
      await remove(account);
    }
    this.accounts = next;
    this.save();
    this.opts.onChange();
    if (failed.length > 0) throw new Error(`a stored login was not removed: ${failed.join('; ')}`);
  }

  private async removeLogin(account: Pick<Account, 'home' | 'store'>): Promise<void> {
    const file = join(account.home, 'auth.json');
    if (existsSync(file)) unlinkSync(file);
    if (account.store !== 'keyring') return;
    const user = codexKeyringUser(account.home);
    await (this.opts.deleteKeyring ?? deleteCodexKeyring)(user);
  }

  private async closeClient(id: string): Promise<void> {
    const client = this.clients.get(id);
    this.clients.delete(id);
    if (client) await client.close();
  }

  /** The logins as the chooser sees them: `codex`, or `codex:chatgpt` / `codex:apiKey` for one kind. */
  held(scope: string): HeldAccount[] {
    const kind = scope.split(':')[1];
    return this.accounts
      .filter((a) => kind === undefined || a.kind === kind)
      .map((a) => {
        const used = [a.usage?.session?.utilization, a.usage?.week?.utilization].filter(
          (v): v is number => v !== undefined,
        );
        return {
          id: a.id,
          label: a.label,
          connected: a.connected,
          signedOut:
            a.kind === 'apiKey'
              ? NO_API_KEY_MESSAGE
              : 'Your ChatGPT sign-in has expired or is missing. Sign in again in Settings > Providers.',
          ...(a.auto !== undefined ? { auto: a.auto } : {}),
          ...(a.identity !== undefined ? { pool: a.identity } : {}),
          ...(a.store === 'server' ? { server: true as const } : {}),
          ...(a.kind === 'apiKey' ? { billsDollars: true } : {}),
          ...(a.usage?.week?.resetsAt !== undefined ? { weekResetsAt: a.usage.week.resetsAt } : {}),
          ...(used.length > 0 ? { utilization: Math.max(...used) } : {}),
        };
      });
  }

  /** The account a turn was given, still held and signed in. */
  chosen(id: string, kind: 'chatgpt' | 'apiKey'): string {
    const account = this.accounts.find((a) => a.id === id && a.kind === kind && a.connected);
    if (!account) throw new Error('The OpenAI account chosen for this turn is no longer available');
    return account.id;
  }

  /** A turn on this account was refused for want of credit; its usage is read again, which is what says by which window. */
  refused(accountId: string, message: string, limit: LimitFacts | undefined): void {
    recordRefusal(this.opts.ledger, accountId, message, limit);
    void this.refresh();
  }
  /** An app-server of its own for one chat's session, on this account's login. */
  async processClient(
    id: string,
    runner?: CodexRunner,
    env: Record<string, string> = {},
    config: string[] = [],
  ): Promise<CodexClient> {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) throw new Error('OpenAI account was disconnected');
    const client = await this.openClient(account, runner, env, config);
    this.processClients.set(client, id);
    return client;
  }
  /**
   * A session on a model endpoint (`modelEndpoints.ts`): no Codex login at all,
   * just app-server under a home of its own with the endpoint's key in `env`.
   * The endpoint is handed to the thread as a custom model provider.
   */
  async endpointProcessClient(
    env: Record<string, string>,
    runner?: CodexRunner,
    config: string[] = [],
  ): Promise<CodexClient> {
    const client = new CodexClient({
      executable: this.opts.executable ?? (await this.runtime.ensure()),
      home: this.endpointHome,
      // Nothing to sign in: never touch the OS keyring for it.
      credentialStore: 'ephemeral',
      env,
      config,
      onStderr: this.stderrLogger('model-endpoint'),
      ...runner,
    });
    try {
      await client.start();
      this.processClients.set(client, undefined);
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }
  /** Every CODEX_HOME this host runs Codex with: each account's, and the endpoints'. */
  homes(): string[] {
    return [...this.accounts.map((a) => a.home), this.endpointHome];
  }
  /** Where Codex keeps endpoint chats' threads: beside the logins, shared by every endpoint. */
  get endpointHome(): string {
    return join(this.opts.root, 'endpoints');
  }
  async releaseClient(client: CodexClient): Promise<void> {
    const id = this.processClients.get(client);
    const account = this.accounts.find((a) => a.id === id);
    // Its last chance to say what it has used: the next process may be days off.
    if (account?.kind === 'chatgpt' && !account.expired && client.alive) {
      await this.readUsage(account, client);
      this.opts.onChange();
    }
    this.processClients.delete(client);
    await client.close();
  }
  /** Changes when an account the model list is read from is added, removed, signed in or out. */
  modelsVersion(): string {
    return this.accounts
      .filter((a) => a.connected)
      .map((a) => `${a.id}:${a.kind}`)
      .join(',');
  }
  async models(): Promise<{ id: string; label: string }[]> {
    const models: { id: string; label: string }[] = [];
    for (const kind of ['chatgpt', 'apiKey'] as const) {
      const account = this.accounts.find((a) => a.connected && a.kind === kind);
      if (!account) continue;
      const client = await this.openClient(account);
      const result = await client
        .request('model/list', { includeHidden: false })
        .finally(() => client.close());
      models.push(
        ...result.data.map((m: RpcObject) => ({
          id: (kind === 'apiKey' ? 'openai/api/' : 'openai/') + m.model,
          label: m.displayName + (kind === 'apiKey' ? ' · OpenAI API (paid)' : ' · ChatGPT'),
        })),
      );
    }
    return models;
  }

  /** A usage reading is the account's own word on credit: a rejected window marks it, credit lifts what it is later than. */
  private noteReading(account: Account, usage: Account['usage'], at: number): void {
    // A reading is the whole of what Codex says: both windows, and a refusal that named neither.
    for (const pool of ['session', 'week'] as const) {
      const window = usage?.[pool];
      if (window === undefined) continue;
      if (window.status !== 'rejected') {
        this.opts.ledger.creditSeen(account.id, at, [pool, 'unscoped']);
        continue;
      }
      this.opts.ledger.mark(account.id, {
        kind: 'limit',
        source: 'reading',
        pool,
        reason: 'ChatGPT usage limit reached',
        ...(window.resetsAt !== undefined ? { until: window.resetsAt } : {}),
      });
    }
  }
  limitInfo(id: string) {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) return undefined;
    const scope =
      account.usage?.week?.status === 'rejected'
        ? ('week' as const)
        : account.usage?.session?.status === 'rejected'
          ? ('session' as const)
          : ('unknown' as const);
    const window = scope === 'unknown' ? undefined : account.usage?.[scope];
    return {
      label: account.label,
      ...(scope !== 'unknown' ? { scope } : {}),
      ...(window?.resetsAt ? { resetsAt: window.resetsAt } : {}),
      ...(window?.utilization !== undefined ? { utilization: window.utilization } : {}),
    };
  }
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.cancel();
    await Promise.all([...this.processClients.keys()].map((c) => c.close()));
    this.processClients.clear();
    await Promise.all([...this.clients.values()].map((c) => c.close()));
  }
}

async function deleteCodexKeyring(user: string): Promise<void> {
  const run = promisify(execFile);
  try {
    if (process.platform === 'darwin')
      await run('security', ['delete-generic-password', '-s', 'Codex Auth', '-a', user]);
    else await run('secret-tool', ['clear', 'service', 'Codex Auth', 'username', user]);
  } catch (err) {
    // There was none to remove: `security` says so with 44, `secret-tool` with 1 and nothing.
    const { code, stderr } = err as { code?: number | string; stderr?: string };
    if (code === 44 || (code === 1 && !stderr?.trim())) return;
    throw err;
  }
}
