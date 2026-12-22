/**
 * The absolute host path a typed one means, or null when it names none. A leading `~` is the host's
 * home; `.` and `..` are resolved here (`..` stops at the root); a trailing `/` is dropped.
 */
export function normalizeTypedPath(typed: string, home: string): string | null {
  const text = typed.trim();
  let full: string;
  if (text === '~' || text.startsWith('~/')) full = home.replace(/\/+$/, '') + text.slice(1);
  else if (text.startsWith('/')) full = text;
  else return null;
  const parts: string[] = [];
  for (const part of full.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** The sentence a host error gives, for a dialog to show. */
export function pathErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
