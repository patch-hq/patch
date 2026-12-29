import { timingSafeEqual } from 'node:crypto';

/** Constant-time check of a presented secret against the server's own. */
export function sameSecret(expected: string, presented: unknown): boolean {
  if (typeof presented !== 'string' || presented.length === 0) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}
