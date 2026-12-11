import { usePreferencesStore } from '../../../stores/preferencesStore.js';
import { isJunkFolder, isReservedSpecialThread } from '@patch/wire';

/** Sentinel folder for the per-host "Custom path…" option. */
export const CUSTOM_FOLDER = '__custom__';

/** Sentinel folder for the per-host "Browse…" option. */
export const BROWSE_FOLDER = '__browse__';

/** Sentinel group value for the Group picker's "New group…" option. */
export const NEW_GROUP = '__new_group__';

/**
 * The Group picker's options (spec/14 § Jobs view): every distinct group
 * already in use across the user's jobs, alphabetical.
 */
export function buildGroupOptions(jobs: readonly { group?: string }[]): string[] {
  const distinct = new Set(jobs.map((j) => j.group).filter((g): g is string => !!g));
  return [...distinct].sort((a, b) => a.localeCompare(b));
}

/** One host's folders in the picker. */
export interface FolderGroup {
  hostId: string;
  /** What the user reads: the host's name, disambiguated by its id. */
  label: string;
  folders: string[];
}

/**
 * Encode a (host, folder) choice into one `<option value>`. The pair is the
 * unit the action stores (spec/08 § Action), so the option has to carry both —
 * a bare path cannot say which host it is on.
 */
export function folderChoiceValue(hostId: string, folder: string): string {
  return JSON.stringify([hostId, folder]);
}

export function parseFolderChoice(value: string): { hostId: string; folder: string } | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [hostId, folder] = parsed as [unknown, unknown];
    if (typeof hostId !== 'string' || typeof folder !== 'string') return null;
    if (hostId === '' || folder === '') return null;
    return { hostId, folder };
  } catch {
    // The only non-encoded option is the disabled "Select…" placeholder.
    return null;
  }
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
 * A host whose every folder is filtered out KEEPS its (now empty) group — the
 * group's `Custom path…` option is the only way to aim a job at a host patch
 * has no project history on.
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
    // special thread on is still a host you can aim a job at, via its
    // Custom path… option. Only the FOLDER is withheld.
    const offerable = !isReservedSpecialThread(c.chatId) && !isJunkFolder(c.folder);
    add(c.hostId, offerable ? c.folder : undefined);
  }
  if (input.includeHostId) add(input.includeHostId);
  return Array.from(byHost.entries()).map(([hostId, folders]) => {
    const name = input.hostNames[hostId];
    return {
      hostId,
      label: name && name !== hostId ? `${name} (${hostId})` : hostId,
      folders,
    };
  });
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
 * Where the Edit link beside the Skill dropdown should point, or why there is
 * no link to offer (spec/14 § Jobs view).
 *
 * The file browser is rooted at a CHAT's folder — `patch.files.request` is
 * keyed on chatId and the host rejects anything escaping that chat's root.
 * So a skill is reachable only through a chat sitting on the same (host,
 * folder) as the action, and only when the skill's file lives under it. Both
 * conditions genuinely fail sometimes: a job that has never run has no chat,
 * and a host-wide skill in `~/.claude/skills` is outside every project
 * folder. NO FALLBACK — a path is never guessed and a link that would 404 is
 * never rendered; the caller shows `reason` instead.
 */
export type SkillLinkTarget =
  | { chatId: string; path: string; name: string }
  | { reason: string }
  | null;

export function resolveSkillLink(input: {
  /** The selected skill's name — empty when none is chosen. */
  skill: string;
  /** Absolute host-side file per skill name, as reported by GET /api/skills. */
  paths: Record<string, string> | undefined;
  /** The action's host + folder. */
  hostId: string;
  folder: string;
  /** Every chat the client knows about. */
  chats: Array<{ chatId: string; folder: string; hostId: string }>;
}): SkillLinkTarget {
  // No skill chosen — there is nothing to link to and nothing to explain.
  if (input.skill === '') return null;
  // An older host answers without paths at all (the field is optional
  // precisely so it can) — say so rather than construct a path from the name.
  // That is a DIFFERENT case from `paths` being present but missing just this
  // skill's key, which is the normal result for a host-level skill (e.g.
  // chrome-cdp lives only in `~/.claude/skills` on the host with Chrome) asked
  // about from a folder/host that genuinely doesn't have it — conflating the
  // two made a real "not on this host" read as "this host can't tell me".
  if (input.paths === undefined) return { reason: 'host does not report skill files' };
  const file = input.paths[input.skill];
  if (file === undefined) return { reason: 'skill not found on this host' };
  const chat = input.chats.find((c) => c.hostId === input.hostId && c.folder === input.folder);
  if (!chat) return { reason: 'no chat in this folder to open it through' };
  // The separator is part of the test: `/project-other/x` starts with
  // `/project` as a string but is a different directory.
  const root = `${chat.folder}/`;
  if (!file.startsWith(root)) return { reason: 'skill lives outside this folder' };
  const path = file.slice(root.length);
  return { chatId: chat.chatId, path, name: path.slice(path.lastIndexOf('/') + 1) };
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
  const here = usePreferencesStore.getState().preferences.timezone;
  if (here !== '' && here !== 'UTC' && !rest.includes(here)) rest.push(here);
  return ['UTC', ...rest.sort()];
}
