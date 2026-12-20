import type { WireEvent, WireEventType } from '@patch/wire';

export type EventOf<T extends WireEventType> = Extract<WireEvent, { type: T }>;

/** Where a run of chat events goes: seen on arrival, committed together once per batch window. */
export interface StreamSink {
  /** Runs synchronously on arrival, before the event waits for its batch. Returning `false` keeps the event out of the batch. */
  observe?(event: WireEvent): void | false;
  apply(batch: WireEvent[]): void;
  /** Runs after `apply` succeeded and the history ledger has recorded what the batch holds. */
  afterApply?(batch: WireEvent[]): void;
}

const globToRegExp = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  );

export type Entry =
  | { kind: 'handler'; handle(event: WireEvent): void }
  | { kind: 'stream'; sink: StreamSink }
  | { kind: 'ignored'; reason: string };

/**
 * Which feature owns each wire event type. A type has exactly one owner: claiming it twice throws, so a
 * clash fails when the app starts. A feature that needs a fact from another owner's event subscribes to
 * that owner, never to the event.
 */
export class EventRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly ignoredPatterns: Array<{ pattern: RegExp; reason: string }> = [];

  own<T extends WireEventType>(type: T, handle: (event: EventOf<T>) => void): void {
    this.claim(type, { kind: 'handler', handle: handle as (event: WireEvent) => void });
  }

  ownStream(types: readonly WireEventType[], sink: StreamSink): void {
    for (const type of types) this.claim(type, { kind: 'stream', sink });
  }

  /** Types this surface receives or never receives and does nothing with. A `*` in a key matches any run of characters. */
  ignore(reasons: Readonly<Record<string, string>>): void {
    for (const [key, reason] of Object.entries(reasons)) {
      if (reason.trim() === '') throw new Error(`ignoring "${key}" needs a reason`);
      if (key.includes('*')) this.ignoredPatterns.push({ pattern: globToRegExp(key), reason });
      else this.claim(key, { kind: 'ignored', reason });
    }
  }

  entryFor(type: string): Entry | undefined {
    const entry = this.entries.get(type);
    if (entry) return entry;
    const ignored = this.ignoredPatterns.find((p) => p.pattern.test(type));
    return ignored && { kind: 'ignored', reason: ignored.reason };
  }

  /** The types in `all` that nobody owns or ignores. */
  unclaimed(all: readonly string[]): string[] {
    return all.filter((type) => this.entryFor(type) === undefined);
  }

  private claim(type: string, entry: Entry): void {
    if (this.entries.has(type)) throw new Error(`event type "${type}" already has an owner`);
    this.entries.set(type, entry);
  }
}
