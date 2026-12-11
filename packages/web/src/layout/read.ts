// Readers for untyped stored JSON. Each throws LayoutCorruptError naming where it went wrong.

export class LayoutCorruptError extends Error {
  constructor(
    readonly path: string,
    readonly value: unknown,
    why: string,
  ) {
    super(`Saved layout is unreadable at ${path}: ${why}`);
    this.name = 'LayoutCorruptError';
  }
}

export function corrupt(path: string, value: unknown, why: string): never {
  throw new LayoutCorruptError(path, value, why);
}

export function rec(v: unknown, path: string): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : corrupt(path, v, 'expected an object');
}

export function arr(v: unknown, path: string): unknown[] {
  return Array.isArray(v) ? v : corrupt(path, v, 'expected an array');
}

export function str(v: unknown, path: string): string {
  return typeof v === 'string' ? v : corrupt(path, v, 'expected a string');
}

export function num(v: unknown, path: string): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : corrupt(path, v, 'expected a number');
}
