import { createHash } from 'node:crypto';

/** JSON with every object's keys in order, so the same value always reads the same. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export const digestOf = (value: unknown): string =>
  createHash('sha256').update(canonical(value)).digest('hex');
