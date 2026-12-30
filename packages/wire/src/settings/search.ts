// Search over the definition (spec/14 § `/settings` details → Search): a setting is found by any
// words in what its page shows of it, so a new entry is searchable with nothing added here.

import { highlightRanges, type SharedSettings } from '../events.js';
import { choiceOptions, entriesOf, hintOf, isGeneric, settingsPagesFor } from './helpers.js';
import type { SettingId } from './ids.js';
import type { Platform, SettingEntry } from './types.js';

export interface SettingsHit {
  pageId: string;
  /** The setting to show on the page; absent when the page itself matched. */
  setting?: SettingId;
  title: string;
  /** Under the title: where a setting is, or what a page is for. */
  detail: string;
}

interface Candidate {
  hit: SettingsHit;
  /** One of the words must be here: a page's name alone does not find everything on it. */
  own: readonly string[];
  context: readonly string[];
}

/** The words of a query, each of which a result has to hold. */
export function settingsTerms(query: string): string[] {
  return query.split(/\s+/).filter((t) => t !== '');
}

const holds = (texts: readonly string[], term: string): boolean =>
  texts.some((t) => highlightRanges(t, [term]).length > 0);

function wordsBeside(entry: SettingEntry, s: SharedSettings): string[] {
  if (!isGeneric(entry)) return [];
  const hint = hintOf(entry, s);
  const options =
    entry.kind === 'choice'
      ? choiceOptions(entry, s).flatMap((o) => [o.label, ...(o.hint === undefined ? [] : [o.hint])])
      : [];
  return [...(hint === null ? [] : [hint]), ...options];
}

function rowsOf(entry: SettingEntry, s: SharedSettings): readonly string[] {
  if (entry.kind !== 'custom' && entry.kind !== 'local') return [];
  return typeof entry.rows === 'function' ? entry.rows(s) : (entry.rows ?? []);
}

/**
 * The settings and pages this app shows that hold every word of `query`. A match in the name comes
 * before one elsewhere, and a setting before a page. `appRows` names the rows only the app knows.
 */
export function searchSettings(
  query: string,
  platform: Platform,
  s: SharedSettings,
  appRows: Partial<Record<SettingId, readonly string[]>> = {},
): SettingsHit[] {
  const terms = settingsTerms(query);
  if (terms.length === 0) return [];
  const settings: Candidate[] = [];
  const pages: Candidate[] = [];
  for (const page of settingsPagesFor(platform, s)) {
    pages.push({
      hit: { pageId: page.id, title: page.title, detail: page.intro },
      own: [page.title, page.intro],
      context: [],
    });
    for (const { title: section, entries } of entriesOf(page.id, platform, s)) {
      const heading = section === undefined ? [] : [section];
      const detail = [page.title, ...heading.filter((h) => h !== page.title)].join(' · ');
      for (const { id, entry } of entries) {
        const name = entry.kind === 'prompt' ? entry.title : entry.label;
        const beside = [...heading, ...wordsBeside(entry, s)];
        const names = new Set([name, ...rowsOf(entry, s), ...(appRows[id] ?? [])]);
        for (const title of names) {
          // A setting named as its page is found as the page.
          if (title === undefined || title === page.title) continue;
          settings.push({
            hit: { pageId: page.id, setting: id, title, detail },
            own: [title, ...beside],
            context: [page.title],
          });
        }
      }
    }
  }
  const found = [...settings, ...pages].filter(
    ({ own, context }) =>
      terms.some((t) => holds(own, t)) && terms.every((t) => holds([...own, ...context], t)),
  );
  const named = ({ hit }: Candidate): boolean => terms.every((t) => holds([hit.title], t));
  return [...found.filter(named), ...found.filter((c) => !named(c))].map((c) => c.hit);
}
