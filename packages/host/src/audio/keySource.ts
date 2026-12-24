// A provider key as a voice engine receives it: a fixed value or function (tests,
// in-process smoke runs), or the host's handle on a key the server holds
// (providerKeys.ts). Engines read it at the moment they open a session or send a
// request, never at construction, so a key set or revoked from Settings →
// Connected services applies without a restart.

export interface HeldKey {
  /** Whether the account has the key, without asking for it. */
  has(): boolean;
  read(): Promise<string | undefined>;
}

export type KeySource = string | HeldKey | (() => string | undefined) | undefined;

/** Whether there is a key to read. */
export function hasKey(source: KeySource): boolean {
  if (typeof source === 'object') return source.has();
  const v = typeof source === 'function' ? source() : source;
  return v !== undefined && v.length > 0;
}

/** The key, where whether there is one was already checked: throws when it has gone since. */
export async function requireKey(source: KeySource, what: string): Promise<string> {
  const key = await readKey(source);
  if (key === undefined) throw new Error(`audio server: ${what} has no key`);
  return key;
}

/** The key in force right now, or undefined when there is none. Empty = none. */
export async function readKey(source: KeySource): Promise<string | undefined> {
  const v =
    typeof source === 'object'
      ? await source.read()
      : typeof source === 'function'
        ? source()
        : source;
  return v === undefined || v.length === 0 ? undefined : v;
}
