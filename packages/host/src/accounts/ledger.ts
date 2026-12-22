import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type LedgerKind = 'limit' | 'out' | 'cap';
export type LedgerSource = 'refusal' | 'reading' | 'cap';

/**
 * Which pool of an account a refusal ran into. A usage reading lifts only the
 * pools it measured: the probe reads the two windows, so it cannot lift the
 * extra-usage credit a model needs on top of them.
 *   session, week  the account's own windows
 *   credits        what one model needs beyond them ("requires usage credits")
 *   account        billing that needs a person
 *   cap            a spending cap Patch enforces
 *   signin         the credential is refused
 *   unscoped       a refusal that names no pool
 */
export type Pool = 'session' | 'week' | 'credits' | 'account' | 'cap' | 'signin' | 'unscoped';
const POOLS: readonly Pool[] = [
  'session',
  'week',
  'credits',
  'account',
  'cap',
  'signin',
  'unscoped',
];

/** Why an account cannot take a turn, and until when. */
export interface LedgerEntry {
  accountId: string;
  kind: LedgerKind;
  source: LedgerSource;
  pool: Pool;
  /** Only for `credits`: the model that needs them. Other models run. */
  model?: string;
  /** When it returns. Absent: until a credit reading, a new credential or a lifted cap. */
  until?: number;
  /** When the entry was first recorded; a credit reading only lifts what it is later than. */
  at: number;
  reason: string;
}

export type LedgerMark = Pick<LedgerEntry, 'kind' | 'source' | 'reason'> &
  Partial<Pick<LedgerEntry, 'until' | 'at' | 'pool' | 'model'>>;

export interface LedgerOptions {
  now?: () => number;
  initial?: readonly LedgerEntry[];
  /** The accounts sharing this account's pool of credit, itself included. */
  poolOf?: (accountId: string) => readonly string[];
}

/** Told which accounts' entries were recorded, changed or lifted. */
export type LedgerListener = (accountIds: readonly string[]) => void;

/** setTimeout cannot take more than this. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Every account that cannot take a turn, whichever provider it belongs to and
 * whatever told us: a refusal, a usage reading, a spending cap. One entry per
 * account; accounts in one pool of credit are marked and cleared together.
 */
export class AccountLedger {
  /** One entry per account, pool and model: `accountId|pool|model`. */
  readonly #entries = new Map<string, LedgerEntry>();
  readonly #now: () => number;
  readonly #onChange: LedgerListener[] = [];
  readonly #onLift: LedgerListener[] = [];
  #timer: NodeJS.Timeout | undefined;

  constructor(private readonly o: LedgerOptions = {}) {
    this.#now = o.now ?? (() => Date.now());
    for (const e of o.initial ?? []) {
      if (e.until === undefined || e.until > this.#now()) this.#entries.set(keyOf(e), e);
    }
    this.#arm();
  }

  /** An entry was recorded, changed or lifted. */
  onChange(listener: LedgerListener): () => void {
    this.#onChange.push(listener);
    return () => {
      this.#onChange.splice(this.#onChange.indexOf(listener), 1);
    };
  }

  /**
   * Entries were lifted, by a reading, a new credential, a lifted cap or their
   * stated reset passing: credit may have returned, so what waits on it can run.
   */
  onLift(listener: LedgerListener): void {
    this.#onLift.push(listener);
  }

  /** Whether an entry still holds. A lapsed one is as good as gone. */
  #live(e: LedgerEntry): boolean {
    return e.until === undefined || e.until > this.#now();
  }

  /** What stops an account for `model`, the entry that lifts last; a model-credit entry applies only to its own model. */
  blocking(accountId: string, model?: string): LedgerEntry | undefined {
    return this.#latest(
      (e) =>
        e.accountId === accountId &&
        (e.pool !== 'credits' || e.model === undefined || e.model === model),
    );
  }

  /** Any live entry for the account, whatever model it names: what a report shows. */
  get(accountId: string): LedgerEntry | undefined {
    return this.#latest((e) => e.accountId === accountId);
  }

  #latest(match: (e: LedgerEntry) => boolean): LedgerEntry | undefined {
    let latest: LedgerEntry | undefined;
    for (const e of this.#entries.values()) {
      if (!this.#live(e) || !match(e)) continue;
      if (
        latest === undefined ||
        (latest.until !== undefined && (e.until === undefined || e.until > latest.until))
      ) {
        latest = e;
      }
    }
    return latest;
  }

  entries(): LedgerEntry[] {
    return [...this.#entries.values()].filter((e) => this.#live(e));
  }

  /**
   * Record that an account cannot take a turn, and every account in its pool
   * with it. A stated reset already in the past is no reset: the provider
   * still refused. A mark that states no reset keeps one an earlier mark
   * stated. Returns the ids whose entry changed.
   */
  mark(accountId: string, mark: LedgerMark): string[] {
    const now = this.#now();
    const pool = mark.pool ?? 'unscoped';
    const stated = mark.until !== undefined && mark.until > now ? mark.until : undefined;
    const changed: string[] = [];
    for (const id of this.#sharing(accountId, pool)) {
      const key = keyOf({ accountId: id, pool, model: mark.model });
      const found = this.#entries.get(key);
      const old = found !== undefined && this.#live(found) ? found : undefined;
      const until = stated ?? old?.until;
      const next: LedgerEntry =
        old?.source === 'refusal' && mark.source === 'reading'
          ? { ...old, ...(until !== undefined ? { until } : {}) }
          : {
              accountId: id,
              kind: old?.kind === 'out' ? 'out' : mark.kind,
              source: mark.source,
              pool,
              ...(mark.model !== undefined ? { model: mark.model } : {}),
              ...(until !== undefined ? { until } : {}),
              at: mark.source === 'reading' && old !== undefined ? old.at : (mark.at ?? now),
              reason: mark.reason,
            };
      if (old !== undefined && mark.source !== 'refusal' && sameEntry(old, next)) continue;
      this.#entries.set(key, next);
      changed.push(id);
    }
    this.#changed(changed);
    return changed;
  }

  /** The accounts a mark on this pool reaches: a refused credential and a spending cap are each their own account's; the rest is shared. */
  #sharing(accountId: string, pool: Pool): readonly string[] {
    return pool === 'signin' || pool === 'cap'
      ? [accountId]
      : (this.o.poolOf?.(accountId) ?? [accountId]);
  }

  /**
   * A usage reading taken at `readingAt` shows credit in the `measured` pools:
   * lift those, for the account and its pool, where the reading is later than
   * the entry. Anything it did not measure stands.
   */
  creditSeen(accountId: string, readingAt: number, measured: readonly Pool[]): string[] {
    return this.#dropWhere(
      accountId,
      (e) => measured.includes(e.pool) && e.pool !== 'cap' && e.at <= readingAt,
    );
  }

  /** A turn completed on this account and model: whatever stopped them was lifted. */
  worked(accountId: string, model: string | undefined): string[] {
    return this.#dropWhere(
      accountId,
      (e) =>
        e.pool !== 'cap' && (e.pool !== 'credits' || e.model === undefined || e.model === model),
    );
  }

  /** A person asked to try again: drop what is held against the accounts and their pools, so one real attempt is made. */
  forgetMarks(accountIds: readonly string[]): string[] {
    return accountIds.flatMap((id) => this.#dropWhere(id, (e) => e.pool !== 'cap'));
  }

  /** Lift an account's entries whatever recorded them: a new credential, a raised cap. */
  clear(accountId: string): boolean {
    return this.#drop((e) => e.accountId === accountId).length > 0;
  }

  clearAll(): void {
    this.#drop(() => true);
  }

  close(): void {
    clearTimeout(this.#timer);
  }

  /** Drop matching entries of the account and every account sharing its pool. */
  #dropWhere(accountId: string, match: (e: LedgerEntry) => boolean): string[] {
    const ids = new Set(this.o.poolOf?.(accountId) ?? [accountId]);
    return this.#drop((e) =>
      (ids.has(e.accountId) && e.pool !== 'signin') || e.accountId === accountId ? match(e) : false,
    );
  }

  #drop(match: (e: LedgerEntry) => boolean): string[] {
    const dropped = new Set<string>();
    for (const [key, e] of this.#entries) {
      if (!match(e)) continue;
      this.#entries.delete(key);
      dropped.add(e.accountId);
    }
    const ids = [...dropped];
    this.#changed(ids);
    if (ids.length > 0) for (const l of this.#onLift) l(ids);
    return ids;
  }

  #changed(ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.#arm();
    for (const l of this.#onChange) l(ids);
  }

  /** One timer, at the earliest `until`: the lapse is an event, not a sweep. */
  #arm(): void {
    clearTimeout(this.#timer);
    const untils = [...this.#entries.values()].flatMap((e) =>
      e.until === undefined ? [] : [e.until],
    );
    if (untils.length === 0) return;
    const delay = Math.min(Math.max(Math.min(...untils) - this.#now(), 0), MAX_TIMER_MS);
    this.#timer = setTimeout(() => this.#lapse(), delay);
    this.#timer.unref();
  }

  #lapse(): void {
    const now = this.#now();
    this.#drop((e) => e.until !== undefined && e.until <= now);
    this.#arm();
  }
}

const keyOf = (e: Pick<LedgerEntry, 'accountId' | 'pool' | 'model'>): string =>
  `${e.accountId}|${e.pool}|${e.model ?? ''}`;

const sameEntry = (a: LedgerEntry, b: LedgerEntry): boolean =>
  a.kind === b.kind && a.source === b.source && a.until === b.until && a.reason === b.reason;

/** The ledger file. It is re-derivable: one that cannot be read, or lists entries without a pool, is logged and dropped. */
export function readLedgerFile(path: string): LedgerEntry[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (
      Array.isArray(raw) &&
      raw.every(
        (e) =>
          e !== null &&
          typeof e === 'object' &&
          typeof e.accountId === 'string' &&
          typeof e.reason === 'string' &&
          typeof e.at === 'number' &&
          POOLS.includes(e.pool) &&
          (e.until === undefined || typeof e.until === 'number'),
      )
    ) {
      return raw;
    }
    console.error(`account ledger: discarding ${path}: not a list of entries by pool`);
    return [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    console.error(`account ledger: ignoring unreadable ${path}:`, error);
    return [];
  }
}

export function writeLedgerFile(path: string, entries: readonly LedgerEntry[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}
