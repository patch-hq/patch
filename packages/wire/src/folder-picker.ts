// The folder picker's text logic, shared by web's pop-up and the phone's sheet
// (spec/14 § New-chat setup row → folder picker, spec/15 § Folder picker sheet).
// One search box: plain text filters the project list; text starting with `/`
// or `~` is a path, completed live against the host's directory listing.

/** Basename, trailing slashes ignored (same rule as `folderName`, kept here to avoid an import cycle). */
function baseName(folder: string): string {
  const segs = folder.split('/').filter((x) => x.length > 0);
  return segs[segs.length - 1] ?? folder;
}

/** `/home/sam/x` or `/Users/sam/x` → `~/x`; anything else unchanged. */
export function shortHomePath(path: string): string {
  const m = /^\/(home|Users)\/[^/]+(\/|$)/.exec(path);
  if (!m) return path;
  return `~${path.slice(m[0].length - (m[2] ? 1 : 0))}`;
}

/** Path mode starts the moment the text begins with `/` or `~`. */
export function isPathQuery(query: string): boolean {
  const q = query.trim();
  return q.startsWith('/') || q.startsWith('~');
}

/** A project matches when its name or its short path contains the text, any case. */
export function folderMatches(folder: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    baseName(folder).toLowerCase().includes(q) || shortHomePath(folder).toLowerCase().includes(q)
  );
}

export interface PathQuery {
  /** What to pass to the browse API: `~`, `/`, or a path without a trailing `/`. */
  dir: string;
  /** The partial last segment typed after the final `/`. */
  partial: string;
}

/** `~/projects/po` → `{ dir: '~/projects', partial: 'po' }`; `~/` → `{ dir: '~', partial: '' }`. */
export function splitPathQuery(query: string): PathQuery {
  if (query === '~' || query === '/') return { dir: query, partial: '' };
  const idx = query.lastIndexOf('/');
  if (idx === -1) return { dir: query, partial: '' };
  return { dir: query.slice(0, idx) || '/', partial: query.slice(idx + 1) };
}

/** Browse entries whose name starts with the typed partial segment. */
export function filterPathEntries<T extends { name: string }>(entries: T[], partial: string): T[] {
  if (!partial) return entries;
  const p = partial.toLowerCase();
  return entries.filter((e) => e.name.toLowerCase().startsWith(p));
}

/** The text a tapped suggestion completes to: the directory joined to the entry, ready to drill on. */
export function completePath(dir: string, name: string): string {
  return `${dir.endsWith('/') ? dir : `${dir}/`}${name}/`;
}

/** The typed path without a trailing `/` (`~/x/` → `~/x`), keeping a bare `/` or `~`. */
export function trimPathQuery(query: string): string {
  const q = query.trim();
  return q.length > 1 ? q.replace(/\/+$/, '') : q;
}
