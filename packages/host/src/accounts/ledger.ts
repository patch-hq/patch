import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type LedgerKind = 'limit' | 'out' | 'cap';
export type LedgerSource = 'refusal' | 'reading' | 'cap';

/** Why an account cannot take a turn, and until when. */
export interface LedgerEntry {
  accountId: string;
  kind: LedgerKind;
  source: LedgerSource;
  /** When it returns. Absent: until a credit reading, a new credential or a lifted cap. */
  until?: number;
  /** When the entry was first recorded; a credit reading only lifts what it is later than. */
  at: number;
  reason: string;
}

export type LedgerMark = Pick<LedgerEntry, 'kind' | 'source' | 'reason'> &
  Partial<Pick<LedgerEntry, 'until' | 'at'>>;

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
  readonly #entries = new Map<string, LedgerEntry>();
  readonly #now: () => number;
  readonly #onChange: LedgerListener[] = [];
  readonly #onLift: LedgerListener[] = [];
  #timer: NodeJS.Timeout | undefined;

  constructor(private readonly o: LedgerOptions = {}) {
    this.#now = o.now ?? (() => Date.now());
    for (const e of o.initial ?? []) {
      if (e.until === undefined || e.until > this.#now()) this.#entries.set(e.accountId, e);
    }
    this.#arm();
  }

  /** An entry was recorded, changed or lifted. */
  onChange(listener: LedgerListener): void {
    this.#onChange.push(listener);
  }

  /**
   * Entries were lifted, by a reading, a new credential, a lifted cap or their
   * stated reset passing: credit may have returned, so what waits on it can run.
   */
  onLift(listener: LedgerListener): void {
    this.#onLift.push(listener);
  }

  /** The live entry for an account; a lapsed one is gone. */
  get(accountId: string): LedgerEntry | undefined {
    const e = this.#entries.get(accountId);
    return e !== undefined && (e.until === undefined || e.until > this.#now()) ? e : undefined;
  }

  entries(): LedgerEntry[] {
    return [...this.#entries.values()].filter((e) => this.get(e.accountId) !== undefined);
  }

  /**
   * Record that an account cannot take a turn, and every account in its pool
   * with it. A stated reset already in the past is no reset: the provider
   * still refused. A mark that states no reset keeps one an earlier mark
   * stated. Returns the ids whose entry changed.
   */
  mark(accountId: string, mark: LedgerMark): string[] {
    const now = this.#now();
    const stated = mark.until !== undefined && mark.until > now ? mark.until : undefined;
    const changed: string[] = [];
    for (const id of this.o.poolOf?.(accountId) ?? [accountId]) {
      const old = this.get(id);
      const until = stated ?? old?.until;
      const next: LedgerEntry =
        old?.source === 'refusal' && mark.source === 'reading'
          ? { ...old, ...(until !== undefined ? { until } : {}) }
          : {
              accountId: id,
              kind: old?.kind === 'out' ? 'out' : mark.kind,
              source: mark.source,
              ...(until !== undefined ? { until } : {}),
              at: mark.source === 'reading' && old !== undefined ? old.at : (mark.at ?? now),
              reason: mark.reason,
            };
      if (old !== undefined && mark.source !== 'refusal' && sameEntry(old, next)) continue;
      this.#entries.set(id, next);
      changed.push(id);
    }
    this.#changed(changed);
    return changed;
  }

  /**
   * A usage reading taken at `readingAt` shows credit: lift what it is later
   * than, for the account and its pool. A cap is lifted only by `clear`.
   */
  creditSeen(accountId: string, readingAt: number): string[] {
    const lifted = (this.o.poolOf?.(accountId) ?? [accountId]).filter((id) => {
      const e = this.get(id);
      return e !== undefined && e.source !== 'cap' && e.at <= readingAt;
    });
    return this.#drop(lifted);
  }

  /** Lift an account's entry whatever recorded it: a new credential, a raised cap. */
  clear(accountId: string): boolean {
    return this.#drop([accountId]).length > 0;
  }

  clearAll(): void {
    this.#drop([...this.#entries.keys()]);
  }

  close(): void {
    clearTimeout(this.#timer);
  }

  #drop(ids: readonly string[]): string[] {
    const dropped = ids.filter((id) => this.#entries.delete(id));
    this.#changed(dropped);
    if (dropped.length > 0) for (const l of this.#onLift) l(dropped);
    return dropped;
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
    const gone = [...this.#entries.values()]
      .filter((e) => e.until !== undefined && e.until <= now)
      .map((e) => e.accountId);
    this.#drop(gone);
    this.#arm();
  }
}

const sameEntry = (a: LedgerEntry, b: LedgerEntry): boolean =>
  a.kind === b.kind && a.source === b.source && a.until === b.until && a.reason === b.reason;

/** The ledger file. It is re-derivable, so an unreadable one costs a refused turn, not the host. */
export function readLedgerFile(path: string): LedgerEntry[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (e) =>
          e !== null &&
          typeof e === 'object' &&
          typeof e.accountId === 'string' &&
          typeof e.reason === 'string' &&
          typeof e.at === 'number' &&
          (e.until === undefined || typeof e.until === 'number'),
      )
      .map((e) => ({ ...e, kind: e.kind ?? 'limit', source: e.source ?? 'refusal' }));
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
