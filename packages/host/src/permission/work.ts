// A piece of work this host runs itself, resolved once: what the person is asked about, what is hashed and
// what runs are the same value.

import { createHash } from 'node:crypto';
import type { SensitiveUse } from '@patch/wire';

export interface Work<T> {
  /** What needs a person's leave. Empty when the caller may always do it. */
  uses: SensitiveUse[];
  /** Everything that decides what `run` does, resolved: real paths, defaults filled in. */
  value: unknown;
  /** Runs once, from what was resolved. Its check that nothing moved since is its own first step. */
  run(): T | Promise<T>;
}

/** Work any caller may do. */
export const freely = <T>(run: () => T | Promise<T>): Work<T> => ({ uses: [], value: null, run });

const sorted = (_key: string, v: unknown): unknown =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
    : v;

export const digestOf = ({ uses, value }: Pick<Work<unknown>, 'uses' | 'value'>): string =>
  createHash('sha256').update(JSON.stringify({ uses, value }, sorted)).digest('hex');
