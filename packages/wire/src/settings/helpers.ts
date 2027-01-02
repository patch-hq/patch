// Pure functions over the definition, shared by both apps and the CLI.

import type { ExperimentalFeatureKey, SharedSettings } from '../events.js';
import { SETTINGS } from './entries/index.js';
import type { SettingId } from './ids.js';
import { SETTINGS_PAGES, SETTINGS_PAGE_ALIASES } from './pages.js';
import { readPath, readValue } from './read-write.js';
import { schemaAt } from './schema.js';
import type {
  ChoiceEntry,
  ChoiceOption,
  GenericEntry,
  NumberEntry,
  Platform,
  SettingEntry,
  SettingPath,
  SettingsPage,
  TextEntry,
  TimeEntry,
  Where,
} from './types.js';

export type ExperimentalState = Pick<SharedSettings, ExperimentalFeatureKey>;

export interface ResolvedEntry {
  id: SettingId;
  entry: SettingEntry;
}
export interface ResolvedSection {
  title?: string;
  entries: ResolvedEntry[];
}

/** Whether an app draws something restricted to `platforms`. A `web` row shows in the desktop app too. */
export function appliesTo(where: Pick<Where, 'platforms'>, platform: Platform): boolean {
  const { platforms } = where;
  if (platforms === undefined) return true;
  return platforms.includes(platform) || (platform === 'desktop' && platforms.includes('web'));
}

export function isVisible(where: Where, platform: Platform, s: SharedSettings): boolean {
  if (!appliesTo(where, platform)) return false;
  if (where.experimental !== undefined && !s[where.experimental]) return false;
  return where.when?.(s) ?? true;
}

export function isDisabled(where: Where, s: SharedSettings): boolean {
  return where.disabledWhen?.(s) ?? false;
}

export function settingsPage(id: string): SettingsPage<SettingId> | undefined {
  const resolved = SETTINGS_PAGE_ALIASES[id] ?? id;
  return SETTINGS_PAGES.find((p) => p.id === resolved);
}

/** The pages an app lists, in order: not another platform's, and not behind an experimental switch that is off. */
export function settingsPagesFor(
  platform: Platform,
  s: ExperimentalState,
): readonly SettingsPage<SettingId>[] {
  return SETTINGS_PAGES.filter(
    (p) => appliesTo(p, platform) && (p.experimental === undefined || s[p.experimental]),
  );
}

/** A page's sections with the entries this app shows right now; sections left empty are dropped. */
export function entriesOf(
  pageId: string,
  platform: Platform,
  s: SharedSettings,
): ResolvedSection[] {
  const page = settingsPage(pageId);
  if (page === undefined) throw new Error(`settings: no page called ${pageId}`);
  return page.sections
    .map((section) => ({
      ...(section.title === undefined ? {} : { title: section.title }),
      entries: section.entries
        .map((id): ResolvedEntry => ({ id, entry: SETTINGS[id] }))
        .filter(({ entry }) => isVisible(entry, platform, s)),
    }))
    .filter((section) => section.entries.length > 0);
}

/** A choice's options now, with the saved value added when it is not among them so it shows as it is. */
export function choiceOptions(entry: ChoiceEntry, s: SharedSettings): readonly ChoiceOption[] {
  const options = typeof entry.options === 'function' ? entry.options(s) : entry.options;
  const saved = readValue(entry, s);
  if (saved === undefined || options.some((o) => o.value === saved)) return options;
  return [...options, { value: saved as ChoiceOption['value'], label: String(saved) }];
}

export function hintOf(entry: { hint?: GenericEntry['hint'] }, s: SharedSettings): string | null {
  const { hint } = entry;
  if (hint === undefined) return null;
  return typeof hint === 'function' ? hint(s) : hint;
}

const shown = (n: number): string => String(Number(n.toFixed(6)));

function rangeWords(entry: NumberEntry): string {
  const kind = entry.integer ? 'a whole number' : 'a number';
  const { min, max } = entry;
  if (min !== undefined && max !== undefined) return `${kind} from ${shown(min)} to ${shown(max)}`;
  if (min !== undefined) return `${kind} of at least ${shown(min)}`;
  if (max !== undefined) return `${kind} of at most ${shown(max)}`;
  return kind;
}

export type Validation<V> = { ok: true; value: V } | { ok: false; message: string };

/** One wording for a refused number, on every app. The entry's off value is always allowed. */
export function validateNumber(entry: NumberEntry, text: string): Validation<number> {
  const refuse = { ok: false, message: `${entry.label} must be ${rangeWords(entry)}` } as const;
  const trimmed = text.trim();
  const n = Number(trimmed);
  if (trimmed === '' || !Number.isFinite(n)) return refuse;
  if (entry.off?.value === n) return { ok: true, value: n };
  if (entry.integer && !Number.isInteger(n)) return refuse;
  if (entry.min !== undefined && n < entry.min) return refuse;
  if (entry.max !== undefined && n > entry.max) return refuse;
  return { ok: true, value: n };
}

export function validateText(entry: TextEntry, text: string): Validation<string> {
  const value = text.trim();
  if (entry.required && value === '') {
    return { ok: false, message: `${entry.label} cannot be empty` };
  }
  if (entry.maxLength !== undefined && value.length > entry.maxLength) {
    return { ok: false, message: `${entry.label} must be at most ${entry.maxLength} characters` };
  }
  return { ok: true, value };
}

export function validateTime(entry: TimeEntry, text: string): Validation<string> {
  const value = text.trim();
  if (!schemaAt(entry.path).safeParse(value).success) {
    return { ok: false, message: `${entry.label} must be a time like 07:30` };
  }
  return { ok: true, value };
}

const ON_OFF: Record<string, boolean> = {
  true: true,
  on: true,
  yes: true,
  1: true,
  false: false,
  off: false,
  no: false,
  0: false,
};

/** The words a person types for a switch: true/false, on/off, yes/no, 1/0, any case. Undefined for anything else. */
export function parseOnOff(text: string): boolean | undefined {
  return ON_OFF[text.trim().toLowerCase()];
}

export function isGeneric(entry: SettingEntry): entry is GenericEntry {
  return entry.kind !== 'prompt' && entry.kind !== 'custom' && entry.kind !== 'local';
}

/** The words an entry's value is shown in: a read-out or the CLI. Null for entries with no single value. */
export function describeValue(entry: SettingEntry, s: SharedSettings): string | null {
  if (!isGeneric(entry)) return null;
  const value = readValue(entry, s);
  switch (entry.kind) {
    case 'toggle':
      return value === true ? 'On' : 'Off';
    case 'number': {
      if (entry.off !== undefined && entry.off.value === value) return entry.off.label;
      return entry.unit === undefined ? String(value) : `${String(value)} ${entry.unit}`;
    }
    case 'choice':
      return choiceOptions(entry, s).find((o) => o.value === value)?.label ?? String(value);
    case 'text':
    case 'time':
    case 'model':
      return value === undefined || value === '' ? 'Not set' : String(value);
  }
}

/** What a write of `key` changes, in the words its rows use. Empty when a row does not show the whole of it. */
export function describeChange(
  key: string,
  value: unknown,
  s: SharedSettings,
): { label: string; value: string }[] {
  const next = { ...s, [key]: value } as SharedSettings;
  const rows = Object.values<SettingEntry>(SETTINGS).filter(isGeneric);
  const changed = (isRecord(value) ? Object.keys(value) : [undefined])
    .map((part) => (part === undefined ? key : `${key}.${part}`))
    .filter(
      (path) => !sameValue(readPath(s, path as SettingPath), readPath(next, path as SettingPath)),
    )
    .map((path) => rows.find((row) => row.path === path));
  return changed.every((row) => row !== undefined)
    ? changed.map((row) => ({ label: row.label, value: describeValue(row, next) ?? '' }))
    : [];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
