import type { AccountStrategy } from '@patch/wire';
import type { AccountLedger, LedgerKind } from './ledger.js';

/** One account as the chooser sees it; each provider lists its own. */
export interface HeldAccount {
  id: string;
  label: string;
  /** Has a credential that works (a Bedrock account: its profile is signed in). */
  connected: boolean;
  /** Why it cannot run when `connected` is false, as the chat is told. */
  signedOut?: string;
  /** In the order at all. Absent reads as in. */
  auto?: boolean;
  /** Accounts sharing a pool key share one pool of credit. */
  pool?: string;
  /** Its credential is asked of the server as a turn starts; one that is not (a Bedrock profile) never waits on it. */
  server?: true;
  /** Runs bill dollars (an API key, Bedrock) rather than a subscription. */
  billsDollars?: boolean;
  /** When the weekly window resets, for `soonest-reset`. */
  weekResetsAt?: number;
  /** The higher of session and weekly use, 0–1, for `least-used`. */
  utilization?: number;
}

/** What a provider tells the chooser. `scope` is the provider, or `provider:part` for a part of it. */
export interface AccountSource {
  held(scope: string): HeldAccount[];
  strategy(scope: string): AccountStrategy;
  /** Why a chat pinned to this account cannot run here: it is held on another host. */
  elsewhere?(accountId: string): string | undefined;
}

export class AccountDirectory {
  readonly #sources = new Map<string, AccountSource>();

  register(provider: string, source: AccountSource): void {
    this.#sources.set(provider, source);
  }

  source(scope: string): AccountSource {
    const source = this.#sources.get(scope.split(':')[0]!);
    if (source === undefined) throw new Error(`no accounts are registered for ${scope}`);
    return source;
  }

  held(scope: string): HeldAccount[] {
    return this.source(scope).held(scope);
  }

  /** The accounts in this account's pool of credit, itself included. */
  poolOf(accountId: string): string[] {
    for (const [provider, source] of this.#sources) {
      const all = source.held(provider);
      const own = all.find((a) => a.id === accountId);
      if (own === undefined) continue;
      return own.pool === undefined
        ? [accountId]
        : all.filter((a) => a.pool === own.pool).map((a) => a.id);
    }
    return [accountId];
  }

  find(accountId: string): HeldAccount | undefined {
    for (const [provider, source] of this.#sources) {
      const own = source.held(provider).find((a) => a.id === accountId);
      if (own !== undefined) return own;
    }
    return undefined;
  }
}

export interface ChoiceRequest {
  scope: string;
  /** The model the turn is for: an account out of credit for one model still runs the others. */
  model?: string | undefined;
  /** The account a turn was already told to start on: no choosing, only its credential. */
  chosen?: string | undefined;
  /** The account the chat is pinned to: the only candidate, `auto` or not. */
  pin?: string | undefined;
  /** The account the chat's live session is on; kept while it has credit under a spreading strategy. */
  sessionAccount?: string | undefined;
  /** A turn is starting: a round-robin moves on. Asking where a turn would run does not. */
  starting?: boolean;
  /** Only accounts this accepts are candidates. */
  accepts?: (account: HeldAccount) => boolean;
}

export interface Wait {
  accountId: string;
  label: string;
  kind: LedgerKind;
  resetsAt?: number;
  /** The chat is pinned to this account, so it waits for it rather than for any. */
  pinned: boolean;
}

export type Choice =
  | { account: HeldAccount }
  | { waitingOn: Wait }
  | { refused: { kind: 'signed_out' | 'absent'; reason: string } };

/** What a chat is told when nothing it may use has credit and its turn is not started. */
export function waitText(w: Wait): string {
  const subject = w.pinned
    ? `Pinned to ${w.label}, which is`
    : `No account this chat may use has credit. ${w.label} is`;
  if (w.resetsAt !== undefined) {
    const at = new Date(w.resetsAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return `${subject} ${w.kind === 'cap' ? 'at its monthly spending cap' : 'limited'} until ${at}.`;
  }
  return `${subject} ${w.kind === 'out' ? 'out of credit' : 'limited and states no reset'}.`;
}

/** Which account a turn runs on: the one question every caller asks. */
export class AccountChooser {
  readonly #lastStart = new Map<string, string>();

  constructor(
    private readonly directory: AccountDirectory,
    private readonly ledger: AccountLedger,
  ) {}

  choose(req: ChoiceRequest): Choice {
    const source = this.directory.source(req.scope);
    const held = source.held(req.scope);
    if (req.chosen !== undefined) {
      const account = held.find((a) => a.id === req.chosen);
      if (
        account &&
        req.starting &&
        req.pin === undefined &&
        source.strategy(req.scope) === 'round-robin'
      )
        this.#lastStart.set(req.scope, account.id);
      return account !== undefined
        ? { account }
        : { refused: { kind: 'absent', reason: `Account ${req.chosen} is no longer held here.` } };
    }
    const pinned = req.pin === undefined ? undefined : held.find((a) => a.id === req.pin);
    const elsewhere = req.pin !== undefined && !pinned ? source.elsewhere?.(req.pin) : undefined;
    if (elsewhere !== undefined) return { refused: { kind: 'absent', reason: elsewhere } };

    const strategy = source.strategy(req.scope);
    const candidates = (
      pinned ? [pinned] : this.#ordered(req.scope, strategy, held, req.sessionAccount, req.model)
    ).filter((a) => req.accepts?.(a) ?? true);
    const spent = (a: HeldAccount) => this.ledger.blocking(a.id, req.model);

    const chosen = candidates.find((a) => a.connected && spent(a) === undefined);
    if (chosen !== undefined) {
      if (req.starting && strategy === 'round-robin' && !pinned) {
        this.#lastStart.set(req.scope, chosen.id);
      }
      return { account: chosen };
    }

    const waiting = candidates.filter((a) => a.connected && spent(a) !== undefined);
    if (waiting.length > 0) {
      const returns = (a: HeldAccount) => spent(a)!.until ?? Number.POSITIVE_INFINITY;
      const blame = waiting.reduce((best, a) => (returns(a) < returns(best) ? a : best));
      const entry = spent(blame)!;
      return {
        waitingOn: {
          accountId: blame.id,
          label: blame.label,
          kind: entry.kind,
          ...(entry.until !== undefined ? { resetsAt: entry.until } : {}),
          pinned: pinned !== undefined,
        },
      };
    }
    const first = candidates[0];
    return {
      refused: {
        kind: 'signed_out',
        reason:
          first === undefined
            ? 'No account is set to switch to automatically'
            : (first.signedOut ?? `${first.label} is signed out.`),
      },
    };
  }

  /**
   * The Automatic order for one question. Round-robin begins just after the
   * account the last turn started on; soonest-reset and least-used sort by the
   * readings, accounts with none after those with one, ties in stored order.
   * A spreading strategy keeps the chat on the account its session is on
   * while that has credit, since moving it rebuilds the session from the log.
   */
  #ordered(
    scope: string,
    strategy: AccountStrategy,
    all: readonly HeldAccount[],
    sessionAccount: string | undefined,
    model: string | undefined,
  ): HeldAccount[] {
    const accounts = all.filter((a) => a.auto !== false);
    let ordered: HeldAccount[];
    switch (strategy) {
      case 'priority':
        ordered = accounts;
        break;
      case 'round-robin': {
        const last = accounts.findIndex((a) => a.id === this.#lastStart.get(scope));
        ordered =
          last === -1 ? accounts : [...accounts.slice(last + 1), ...accounts.slice(0, last + 1)];
        break;
      }
      case 'soonest-reset':
        ordered = [...accounts].sort(
          (a, b) => (a.weekResetsAt ?? Infinity) - (b.weekResetsAt ?? Infinity),
        );
        break;
      case 'least-used':
        ordered = [...accounts].sort(
          (a, b) => (a.utilization ?? Infinity) - (b.utilization ?? Infinity),
        );
        break;
    }
    const session =
      strategy === 'priority' ? undefined : ordered.find((a) => a.id === sessionAccount);
    return session !== undefined &&
      session.connected &&
      this.ledger.blocking(session.id, model) === undefined
      ? [session, ...ordered.filter((a) => a !== session)]
      : ordered;
  }
}
