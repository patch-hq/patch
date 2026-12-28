import { requirePreferences } from '@patch/client';
import { isJunkFolder, isReservedSpecialThread } from '@patch/wire';

/** One host's folders in the picker. */
export interface FolderGroup {
  hostId: string;
  /** What the user reads: the host's name, disambiguated by its id. */
  label: string;
  folders: string[];
}

/**
 * The picker's host-grouped options: per host, that host's own published
 * folder registry (its configured roots first, then folders it has recently
 * been used in), then folders seen in existing chats ON THAT HOST
 * (spec/14 § Jobs view). Nothing is merged across hosts — the same
 * path on two hosts is two different directories.
 *
 * Everything except a host's configured ROOTS goes through the recent-folder
 * selection rule (spec/04 § Folders): reserved special threads by chatId where
 * a chat is in hand, then `isJunkFolder` on the path. Without it the editor
 * offered patch's own `threads/{manager,speakers}` working dirs as
 * projects to aim a job at. Roots are user designations and are never filtered,
 * so a root deliberately placed in scratch still shows.
 *
 * A host whose every folder is filtered out KEEPS its (now empty) group — a
 * typed path in the picker is the only way to aim a job at a host patch has
 * no project history on.
 */
export function buildFolderGroups(input: {
  registry: Array<{ hostId: string; roots: string[]; recent: string[] }>;
  chats: Array<{ chatId: string; folder: string; hostId: string }>;
  hostNames: Record<string, string>;
  includeHostId?: string;
}): FolderGroup[] {
  const byHost = new Map<string, string[]>();
  const add = (hostId: string, folder?: string): void => {
    if (!hostId) return;
    const list = byHost.get(hostId) ?? [];
    if (folder && !list.includes(folder)) list.push(folder);
    byHost.set(hostId, list);
  };
  for (const host of input.registry) {
    add(host.hostId);
    for (const f of host.roots) add(host.hostId, f);
    for (const f of host.recent) if (!isJunkFolder(f)) add(host.hostId, f);
  }
  for (const c of input.chats) {
    // The host is registered either way — a host you only ever ran a
    // special thread on is still a host you can aim a job at, via a
    // typed path in the folder picker. Only the FOLDER is withheld.
    const offerable = !isReservedSpecialThread(c.chatId) && !isJunkFolder(c.folder);
    add(c.hostId, offerable ? c.folder : undefined);
  }
  if (input.includeHostId) add(input.includeHostId);
  // A host the list has not named has nothing to be called here, so it is not offered.
  const named = Array.from(byHost.entries()).flatMap(([hostId, folders]) => {
    const name = input.hostNames[hostId];
    return name ? [{ hostId, name, folders }] : [];
  });
  // The id tells apart two hosts of the same name, and is noise otherwise.
  const shared = (name: string): boolean => named.filter((h) => h.name === name).length > 1;
  return named.map(({ hostId, name, folders }) => ({
    hostId,
    label: shared(name) ? `${name} (${hostId})` : name,
    folders,
  }));
}

/**
 * The most-recently-used (host, folder) pair across existing chats — the seed
 * a new job starts from (spec/14 § Jobs view). Returned as a PAIR because
 * either half alone is meaningless.
 *
 * Drawn from the same filtered set the picker offers (spec/04 § Folders), so
 * the editor can never preselect a folder it would refuse to list. This is the
 * half that actually mattered: a special thread is usually the most recently
 * updated chat on the account — it is where automation lands — so an unfiltered
 * MRU silently SAVED `threads/manager` onto every new job.
 *
 * NO FALLBACK: with nothing but thread/junk folders to learn from there is no
 * pair, and null leaves the picker on "Select a host and folder…" with save
 * refusing (spec/08 § Action). An empty field the user must fill beats a
 * plausible-looking wrong one.
 */
export function mostRecentPair(
  chats: Array<{ chatId: string; folder: string; hostId: string; lastUpdated: number }>,
): { folder: string; hostId: string } | null {
  let best: { folder: string; hostId: string; at: number } | null = null;
  for (const c of chats) {
    if (!c.folder || !c.hostId) continue;
    if (isReservedSpecialThread(c.chatId) || isJunkFolder(c.folder)) continue;
    if (!best || c.lastUpdated > best.at) {
      best = { folder: c.folder, hostId: c.hostId, at: c.lastUpdated };
    }
  }
  return best ? { folder: best.folder, hostId: best.hostId } : null;
}

/**
 * Every zone this runtime knows, with `UTC` pinned first (it is the meaning of
 * a trigger with no `timezone`, so it must always be selectable). Read once at
 * module load — the list cannot change while the page is open.
 */
export function timeZoneOptions(): string[] {
  const supported =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const rest = supported.filter((z) => z !== 'UTC');
  // A zone the list somehow lacks (an older ICU, or the browser's own zone
  // reported under an alias) still has to be selectable, or opening an
  // existing job would silently rewrite its zone on save.
  // The account's zone is always selectable, so opening a job cannot rewrite it.
  const here = requirePreferences().timezone;
  if (here !== '' && here !== 'UTC' && !rest.includes(here)) rest.push(here);
  return ['UTC', ...rest.sort()];
}
