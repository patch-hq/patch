// Falling over to the next Claude account when one runs out of credit
// (spec/10-auth.md § Backend credentials — multiple accounts).
//
// A host can hold several accounts. Until now they were only a manual choice:
// a chat pinned one at spawn and stayed on it, so an account hitting its spend
// limit stopped every chat on it dead — 20 job chats erroring in a loop with
// `You've hit your monthly spend limit`, while a second account with credit sat
// unused. The point of holding two accounts is that the second one gets used.
//
// The rules this encodes:
//
//   THE STRATEGY DECIDES THE ORDER; CREDIT DECIDES THE KEY. The host's strategy
//   (and a chat's preferred account, if it has one) puts the keys in an order
//   for this turn, and the turn runs on the first in that order that is
//   connected and not known-exhausted. `priority` is the stored order, first to
//   last. A spent key is skipped whatever the strategy said — a strategy is a
//   preference about which credit to spend, never a reason to fail a turn.
//
//   EXHAUSTION IS TEMPORARY AND DATED. A spend limit clears at a stated time.
//   Exhaustion is recorded with that time where the message gives one, so the
//   account becomes eligible again on its own rather than staying blacklisted
//   until someone notices.
//
//   EXHAUSTED IS NOT REFUSED. An account out of credit is a live account with a
//   valid credential; it is not a bad token, and it must not be disconnected or
//   reported as unauthenticated. Conflating the two is how a working account
//   gets thrown away.
//
// Persisted with its expiry (accountAvailabilityStore.ts) so a restart does not
// send the first turn to an account already known to be out. Records with a
// stated reset lapse on their own; an unreadable file is ignored, not fatal.

/**
 * Why a requested account order cannot be applied, or undefined when it can.
 *
 * Since PRIORITY IS ORDER, a reorder is the whole of "rank the accounts", and
 * it must name exactly the accounts held, each once. Anything else — an id the
 * host does not hold, one left out, one named twice — is refused whole rather
 * than half-applied, because a half-applied order is a priority nobody chose.
 */
export function accountOrderMismatch(
  held: readonly string[],
  requested: readonly string[],
): string | undefined {
  const problems: string[] = [];
  const unknown = requested.filter((id) => !held.includes(id));
  const missing = held.filter((id) => !requested.includes(id));
  const repeated = [...new Set(requested.filter((id, i) => requested.indexOf(id) !== i))];
  if (unknown.length) problems.push(`not held on this host: ${unknown.join(', ')}`);
  if (missing.length) problems.push(`left out: ${missing.join(', ')}`);
  if (repeated.length) problems.push(`named more than once: ${repeated.join(', ')}`);
  if (problems.length === 0) return undefined;
  return `the order must name each held account exactly once (holds: ${held.join(', ') || 'none'}) — ${problems.join('; ')}`;
}

/**
 * Is THIS account blocked right now, from what the provider actually said?
 *
 * Structure first. Claude Code states the limit on the failing message —
 * `quotaLimits.status: 'rejected'` means blocked now, and `error: 'rate_limit'`
 * / `'billing_error'` name the kind — so the decision to try another account
 * does not have to be taken by substring. It matters which way round these are:
 * an account limit is a property of the ACCOUNT and clears only on its reset,
 * so another account helps; a 529 overload or a 429 burst clears in seconds on
 * the same account, and switching is pointless churn. A 529 carries no
 * `quotaLimits` at all, which is exactly the distinction being drawn.
 *
 */
export function isAccountExhausted(
  limit: { kind?: string; status?: string; rateLimitType?: string } | undefined,
  extra: {
    /** The host's own usage probe says this account is blocked now. */
    probeBlocked?: boolean;
  } = {},
): boolean {
  return outOfCreditSignal(limit, extra) !== undefined;
}

/** Where a decision that an account is out of credit came from. */
export type OutOfCreditSource = 'structured' | 'probe';

/**
 * The one provider-generic "this account is out of credit" signal, built only
 * from structured data — never from the wording of an error. Each backend maps
 * its own typed signal into `limit` (Claude: `error` kind + `quotaLimits`,
 * Codex: its `usage_limit_exceeded` code); the usage probe is authoritative too.
 * A failure that carries neither is not out of credit, whatever it says.
 */
export function outOfCreditSignal(
  limit: { kind?: string; status?: string; rateLimitType?: string } | undefined,
  extra: { probeBlocked?: boolean } = {},
): OutOfCreditSource | undefined {
  if (limit !== undefined) {
    if (limit.kind === 'billing_error' || limit.kind === 'usage_limit_exceeded')
      return 'structured';
    if (limit.status === 'rejected') return 'structured';
    // A structured block that says the account is fine is an answer.
    if (limit.status !== undefined) return undefined;
    // A rate_limit naming an account window (five_hour / seven_day) is an
    // account limit; a burst 429 names none.
    if (
      limit.kind === 'rate_limit' &&
      (limit.rateLimitType === 'five_hour' || limit.rateLimitType === 'seven_day')
    ) {
      return 'structured';
    }
  }
  return extra.probeBlocked === true ? 'probe' : undefined;
}

import type { AccountStrategy } from '@patch/wire';
import type { BedrockRun } from './providers/claude/env.js';

/**
 * What a chat is told when every account it may use is already known to have
 * no credit and its turn is not started: the account it waits on and, where
 * one is stated, when that account returns (spec/10 § Limits).
 */
export function spentRefusal(
  label: string,
  kind: 'limit' | 'out',
  resetsAt: number | undefined,
): string {
  if (resetsAt !== undefined) {
    const at = new Date(resetsAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return `No account this chat may use has credit. ${label} is limited until ${at}.`;
  }
  return kind === 'out'
    ? `No account this chat may use has credit. ${label} is out of credit.`
    : `No account this chat may use has credit. ${label} is limited and states no reset.`;
}

/** One account as failover sees it: its id, and whether it has a credential at all. */
export interface FailoverAccount {
  id: string;
  connected: boolean;
  /**
   * In the order at all (spec/10 § Choosing an account). `false`: never chosen
   * by the strategy, by another account running out or by a one-shot call; it
   * runs only for the chat locked to it. Absent reads as in.
   */
  auto?: boolean;
  /**
   * At a cap Patch enforces itself (a Bedrock account's monthly spending cap,
   * spec/10 § Spending caps). No provider refusal would stop a turn on it — the
   * provider would simply run and bill it — so it is never handed out: not by
   * the strategy and not as a lock.
   */
  capped?: boolean;
  /**
   * A current usage reading says this account is at a limit (spec/10 § Account
   * states), with the reset it states if any. Known limited even though no turn
   * has been refused on it yet, so it is never handed out either. Absent means
   * no reading says so — unknown usage is not a limit.
   */
  limited?: { resetsAt?: number };
  /**
   * Which Anthropic organisation the account's token authenticates as.
   *
   * TWO ACCOUNTS SHARING AN ORGANISATION SHARE A POOL. They have one 5-hour
   * window, one weekly window and one overage pool between them, so the second
   * is not somewhere to fail over to — it is the same account under a second
   * label. This host held exactly that, as "Default" and "work", and the
   * rotation dutifully walked from one to the other, asked the same spent
   * account again, and logged "every account is out of credit" having tried
   * one. Undefined means not established, which is treated as "cannot rule out
   * a difference" — the account stays eligible.
   */
  organizationId?: string;
}

interface Exhaustion {
  /** When it becomes eligible again. Undefined = until something clears it. */
  until: number | undefined;
  reason: string;
  /** `out` is billing or credit that needs the user; `limit` clears on its own. */
  kind: 'limit' | 'out';
  /**
   * When this was recorded.
   *
   * Kept because a usage probe and a refused turn can disagree, and the turn
   * wins: an account whose overage window is rejected for ever reads as
   * "has credit" to the probe while Claude Code refuses it as a spend limit.
   * Knowing HOW OLD the refusal is is what lets a later, independent reading
   * be believed as credit returning without the reading taken seconds after
   * the failure un-parking the very turn that just failed.
   */
  at: number;
}

/**
 * What orders the keys for one question (spec/10 § Backend credentials —
 * account strategy). Everything absent is `priority` with no preference, which
 * is what the host did before strategies existed.
 */
export interface RouteOptions {
  strategy?: AccountStrategy;
  /**
   * The key the chat is locked to. It is the ONLY candidate: when it is spent
   * the chat waits or shows the limit card, it does not move to another key.
   * Only the absence of a lock (Automatic) follows the strategy. An id the store
   * no longer holds is ignored here: the chat runs on the host's keys rather
   * than on nothing.
   */
  preferred?: string;
  /**
   * The lock names an account that exists in the shared settings but that this
   * host does not hold — a Bedrock account on another host. The chat is
   * refused rather than moved onto this host's accounts: the user chose to pay
   * for those turns with that account. (A lock to an account REMOVED from the
   * settings is the other case: ignored, and the chat follows the strategy.)
   */
  preferredHeldElsewhere?: boolean;
  /**
   * Auto-resume is on, so a lock does not hold a turn back while its key is
   * spent: the chat runs on whichever other key has credit now, rather than
   * waiting for its own key's reset. The lock itself is untouched — the order is
   * recomputed every turn, so the chat is back on its key the moment it resets.
   */
  resumeOnAnyAccount?: boolean;
  /**
   * The key the chat's live provider session was created on. A session cache
   * belongs to its key, so moving a chat to another key discards the session
   * and rebuilds it from the chat log — for a long-lived chat that is a full
   * re-read and re-compaction of its whole history on EVERY turn. Under a
   * spreading strategy (round-robin, soonest-reset, least-used) this key
   * therefore goes first for as long as it is connected, has credit and is not
   * about to run out; the chat only moves when it has to. Ignored under
   * `priority`, whose whole meaning is "first key with credit, and back to it
   * on reset", and ignored when the chat is locked to a key (`preferred`).
   */
  sessionAccount?: string;
  /**
   * When each key's WEEKLY window resets, for `soonest-reset`. The week is the
   * window whose leftover allowance is actually lost at the reset — the 5-hour
   * session comes round again before anyone would notice. Undefined for a key
   * with no reading, which sorts after every key that has one.
   */
  weekResetsAt?: (accountId: string) => number | undefined;
  /**
   * How much of each key is used, 0–1, for `least-used`: the higher of its
   * session and weekly utilisation, so a key close to either limit is avoided.
   * Undefined for a key with no reading, which sorts after every key that has one.
   */
  utilization?: (accountId: string) => number | undefined;
}

/**
 * Which accounts are currently out of credit, and which key a turn runs on.
 */
export class AccountRotation {
  private readonly exhausted = new Map<string, Exhaustion>();
  /**
   * The key the last round-robin turn STARTED on. The next one starts on the
   * key after it. In memory like everything else here: after a restart the
   * rotation simply begins again at the top, which costs nothing.
   */
  private lastRoundRobinStart: string | undefined;

  constructor(
    private readonly now: () => number = () => Date.now(),
    initial: readonly {
      accountId: string;
      until?: number;
      reason: string;
      kind?: 'limit' | 'out';
      at?: number;
    }[] = [],
    private readonly onChange?: (
      entries: readonly {
        accountId: string;
        until?: number;
        reason: string;
        kind: 'limit' | 'out';
        at: number;
      }[],
    ) => void,
  ) {
    for (const entry of initial) {
      if (entry.until !== undefined && entry.until <= this.now()) continue;
      this.exhausted.set(entry.accountId, {
        until: entry.until,
        reason: entry.reason,
        kind: entry.kind ?? 'limit',
        at: entry.at ?? this.now(),
      });
    }
  }

  private changed(): void {
    this.onChange?.([...this.exhausted.entries()].map(([accountId, e]) => ({ accountId, ...e })));
  }

  /** Record that an account has no credit, and when it comes back if known. */
  markExhausted(
    accountId: string,
    reason: string,
    until?: number,
    at?: number,
    kind: 'limit' | 'out' = 'limit',
  ): void {
    // A refusal that states no reset must not erase one an earlier refusal did
    // state: with no instant the account arms no retry, and waits on a probe.
    const known = this.exhausted.get(accountId)?.until;
    const kept = until ?? (known !== undefined && known > this.now() ? known : undefined);
    this.exhausted.set(accountId, { until: kept, reason, kind, at: at ?? this.now() });
    this.changed();
  }

  /**
   * Record that an account has no credit, AND that every account sharing its
   * organisation has none either.
   *
   * Not an optimisation — a correction. The siblings do not have their own
   * credit to try; they are the same account. Marking them here is what turns
   * "walk forward and fail again on the same pool" into "there is nowhere to
   * go, wait for the reset", which is a different and honest outcome.
   *
   * Returns the ids marked, so the caller can say in the log that a failure on
   * one account sidelined another.
   */
  markExhaustedWithSiblings(
    accounts: readonly FailoverAccount[],
    accountId: string,
    reason: string,
    until?: number,
    kind: 'limit' | 'out' = 'limit',
  ): string[] {
    this.markExhausted(accountId, reason, until, undefined, kind);
    const org = accounts.find((a) => a.id === accountId)?.organizationId;
    const marked = [accountId];
    if (org === undefined) return marked;
    for (const sibling of accounts) {
      if (sibling.id === accountId || sibling.organizationId !== org) continue;
      this.markExhausted(
        sibling.id,
        `shares a Claude account with the key that ran out: ${reason}`,
        until,
        undefined,
        kind,
      );
      marked.push(sibling.id);
    }
    return marked;
  }

  /**
   * An account is usable again — its limit reset, or it was topped up.
   *
   * Returns whether it HAD been recorded as spent, so a caller resuming work on
   * the strength of it can say a thing changed rather than announce a resume
   * for an account nobody was waiting on.
   */
  clear(accountId: string): boolean {
    const changed = this.exhausted.delete(accountId);
    if (changed) this.changed();
    return changed;
  }

  /**
   * Everything is eligible again. Called when an account is ADDED: a new
   * credential is the one event that can change the answer for every OTHER
   * account too (the user has just told us the situation changed), and the cost
   * of being wrong is one refused turn that re-marks it.
   */
  clearAll(): void {
    if (this.exhausted.size === 0) return;
    this.exhausted.clear();
    this.changed();
  }

  /**
   * When this account was recorded as spent, or undefined when it is not
   * recorded at all.
   *
   * Deliberately does NOT expire the record the way `isExhausted` does: the
   * caller asking this is asking "is anything waiting on this account, and
   * since when", and an entry whose stated reset has just passed is exactly
   * the one it needs to see.
   */
  markedAt(accountId: string): number | undefined {
    return this.exhausted.get(accountId)?.at;
  }

  /** When a spent account comes back, if the limit said. */
  exhaustedUntil(accountId: string): number | undefined {
    return this.isExhausted(accountId) ? this.exhausted.get(accountId)?.until : undefined;
  }

  /** Is this account known to be out of credit right now? */
  isExhausted(accountId: string): boolean {
    const e = this.exhausted.get(accountId);
    if (!e) return false;
    if (e.until !== undefined && this.now() >= e.until) {
      // Its stated reset has passed; let it prove itself rather than staying
      // blacklisted on an old reading.
      this.exhausted.delete(accountId);
      this.changed();
      return false;
    }
    return true;
  }

  /** The soonest moment any exhausted account becomes eligible, if any says. */
  earliestReset(): number | undefined {
    const times = [...this.exhausted.values()]
      .map((e) => e.until)
      .filter((t): t is number => t !== undefined && t > this.now());
    return times.length > 0 ? Math.min(...times) : undefined;
  }

  /**
   * The account a turn should run on: the FIRST key in the route's order that
   * is connected and has credit, or undefined when none does.
   *
   * Not an "active account", which is an account-management idea and has never
   * been about turns. The sequence is the host's, and the same question
   * is asked for every turn, so a key running out is not something each chat
   * discovers by failing on it: one turn learns key 1 is spent and every turn
   * after that lands on key 2 without failing at all.
   *
   * Nothing has to move anything back, either. When key 1's limit resets it is
   * simply first again, because the answer is recomputed from the order every
   * time.
   *
   * Everything spent is undefined, never "the first connected key so the
   * provider can refuse it" (spec/10 § Choosing an account): a turn on an
   * account already known to be limited costs a model start and teaches
   * nothing. The caller says why nothing may run (`spentInRoute`) and the turn
   * pauses as a limit without asking any model.
   */
  effectiveAccount(
    accounts: readonly FailoverAccount[],
    route: RouteOptions = {},
  ): string | undefined {
    return this.usableAccount(accounts, route);
  }

  /**
   * The accounts this route may use that are connected but known to have no
   * credit, in the route's order: recorded spent, at a usage reading's limit,
   * or at a cap Patch enforces. What a turn with nowhere to run is waiting for.
   * `resetsAt` is when that account is expected back, where anything states it.
   */
  spentInRoute(
    accounts: readonly FailoverAccount[],
    route: RouteOptions = {},
  ): {
    accountId: string;
    capped: boolean;
    kind: 'limit' | 'out';
    reason?: string;
    resetsAt?: number;
  }[] {
    const now = this.now();
    return this.order(accounts, route)
      .filter((a) => a.connected && !this.spendable(a))
      .map((a) => {
        const recorded = this.isExhausted(a.id) ? this.exhausted.get(a.id) : undefined;
        const resets = [recorded?.until, a.limited?.resetsAt].filter(
          (t): t is number => t !== undefined && t > now,
        );
        return {
          accountId: a.id,
          capped: a.capped === true,
          kind: recorded?.kind ?? 'limit',
          ...(recorded !== undefined ? { reason: recorded.reason } : {}),
          ...(resets.length > 0 ? { resetsAt: Math.min(...resets) } : {}),
        };
      });
  }

  /**
   * `effectiveAccount` for a turn that is actually STARTING — the one call that
   * moves the round-robin on. Everything else (failover asking where the re-run
   * will land, a one-shot, a report) peeks, so asking does not skip a key.
   *
   * A chat locked to an account does not move it: its turn was never the
   * rotation's to hand out.
   */
  startTurn(accounts: readonly FailoverAccount[], route: RouteOptions = {}): string | undefined {
    const chosen = this.effectiveAccount(accounts, route);
    if (route.strategy === 'round-robin' && route.preferred === undefined && chosen !== undefined) {
      this.lastRoundRobinStart = chosen;
    }
    return chosen;
  }

  /**
   * Record where a round-robin turn started, for a backend that picks its key
   * itself (Codex judges credit from its own readings) but shares this order.
   */
  noteStart(accountId: string, route: RouteOptions): void {
    if (route.strategy === 'round-robin' && route.preferred === undefined) {
      this.lastRoundRobinStart = accountId;
    }
  }

  /**
   * Every stored key in the order this question should try them.
   *
   * Round-robin rotates the stored order to begin just after the key the last
   * round-robin turn started on, so consecutive turns land on consecutive keys
   * and a spent key is stepped over rather than stalling the rotation.
   * Soonest-reset sorts by weekly reset, earliest first; least-used by
   * utilisation, lowest first. Ties and unread keys keep their stored order.
   *
   * An account with `auto` off is left out, unless it is the lock (`preferred`).
   * A lock to an account held on another host (`preferredHeldElsewhere`)
   * orders nothing: the chat may not run here.
   */
  order(allAccounts: readonly FailoverAccount[], route: RouteOptions = {}): FailoverAccount[] {
    if (
      route.preferred !== undefined &&
      route.preferredHeldElsewhere === true &&
      !allAccounts.some((a) => a.id === route.preferred)
    ) {
      return [];
    }
    const accounts = allAccounts.filter((a) => a.auto !== false || a.id === route.preferred);
    let ordered: FailoverAccount[];
    switch (route.strategy ?? 'priority') {
      case 'priority':
        ordered = [...accounts];
        break;
      case 'round-robin': {
        const last = accounts.findIndex((a) => a.id === this.lastRoundRobinStart);
        ordered =
          last === -1
            ? [...accounts]
            : [...accounts.slice(last + 1), ...accounts.slice(0, last + 1)];
        break;
      }
      case 'soonest-reset': {
        const at = (a: FailoverAccount) => route.weekResetsAt?.(a.id) ?? Number.POSITIVE_INFINITY;
        // Array.prototype.sort is stable, so equal resets keep the stored order.
        ordered = [...accounts].sort((a, b) => at(a) - at(b));
        break;
      }
      case 'least-used': {
        const used = (a: FailoverAccount) => route.utilization?.(a.id) ?? Number.POSITIVE_INFINITY;
        ordered = [...accounts].sort((a, b) => used(a) - used(b));
        break;
      }
    }
    const session =
      route.strategy !== undefined && route.strategy !== 'priority'
        ? ordered.find((a) => a.id === route.sessionAccount)
        : undefined;
    if (session && this.spendable(session)) {
      ordered = [session, ...ordered.filter((a) => a.id !== session.id)];
    }
    const locked = ordered.find((a) => a.id === route.preferred);
    if (!locked) return ordered;
    if (route.resumeOnAnyAccount === true && locked.connected && !this.spendable(locked)) {
      // Locked key first, so a host with nothing spendable names the locked
      // key's limit first; the usable lookups skip it while it is spent.
      return [locked, ...ordered.filter((a) => a.id !== locked.id)];
    }
    return [locked];
  }

  /**
   * The first key that is connected and has credit, or undefined when NONE
   * does.
   *
   * "Is there a key worth retrying on" must be allowed to answer no: a host
   * that always named a key re-ran the same turn for hours on 2026-09-07
   * instead of waiting for a reset.
   */
  usableAccount(
    accounts: readonly FailoverAccount[],
    route: RouteOptions = {},
  ): string | undefined {
    return this.order(accounts, route).find((a) => this.spendable(a))?.id;
  }

  /**
   * EVERY key that is connected and has credit, in priority order.
   *
   * `usableAccount` answers "where does this call start"; this answers "and
   * where does it go next when the provider refuses that one mid-call". A
   * one-shot AI call has no turn machinery behind it to learn from a failure
   * and re-resolve on the next tick — it either walks the list itself or it
   * gives up on the first spent key, which is how title and status generation
   * came to be silently dead for a night while every chat around them ran fine
   * on the second account.
   */
  usableAccounts(accounts: readonly FailoverAccount[], route: RouteOptions = {}): string[] {
    return this.order(accounts, route)
      .filter((a) => this.spendable(a))
      .map((a) => a.id);
  }

  /** Connected, not known to be spent or limited, and not at a cap Patch enforces. */
  private spendable(a: FailoverAccount): boolean {
    return a.connected && a.capped !== true && a.limited === undefined && !this.isExhausted(a.id);
  }

  /** For logs and the host report: what is currently sidelined and why. */
  snapshot(): {
    accountId: string;
    until: number | undefined;
    reason: string;
    kind: 'limit' | 'out';
    at: number;
  }[] {
    return [...this.exhausted.entries()]
      .filter(([id]) => this.isExhausted(id))
      .map(([accountId, e]) => ({
        accountId,
        until: e.until,
        reason: e.reason,
        kind: e.kind,
        at: e.at,
      }));
  }
}

/**
 * Run one AI call on whichever stored account still has credit.
 *
 * Every AI call in the host goes through this — turns, titles, status
 * summaries, the model catalogue. `run` is invoked with an access token; it
 * throws to report failure, and the runner reads the provider's own message to
 * decide whether that means THIS ACCOUNT is spent (walk to the next one) or
 * something else went wrong (give up, the next account would fail identically).
 *
 * Resolves to `null` when no account could complete the call, so the caller's
 * existing "no result, leave things unchanged" path handles an exhausted host
 * without a second failure mode to write.
 *
 * On a Claude on Amazon Bedrock account `accessToken` is `''` and `bedrock`
 * names the profile; `sdkCredential` turns the pair into the SDK's options.
 */
export type RunOnAccountWithCredit = <T>(
  label: string,
  run: (accessToken: string, bedrock?: BedrockRun) => Promise<T>,
  /** `subscriptionOnly`: skip Bedrock and API-key accounts (they bill dollars); null if none is left. */
  opts?: { subscriptionOnly?: boolean },
) => Promise<T | null>;
