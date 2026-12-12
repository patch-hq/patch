// The server's half of the prompt catalogue (BUILD-PLAN § 1, "Editing, storing, applying" and
// "The migration"). Pure functions over `promptOverrides`; `SharedSettingsService` owns the state.
//
//   validate      a save is refused, with the prompt named, when its text breaks the entry's slot
//                 rules or names a prompt the catalogue does not have. Nothing is dropped quietly.
//   migrate       the legacy prompt settings become overrides, once (versioned in settings-state).
//   derive        until the minimum protocol next rises, the legacy fields stay in the snapshot,
//                 computed from the overrides, so an older host and the phone APK read what they did.
//   write-through a legacy-field write from an older surface becomes a patch to `promptOverrides`.

import { createHash } from 'node:crypto';
import {
  LEGACY_PROMPT_FIELDS,
  promptTextProblems,
  type PromptCatalogue,
  type PromptOverride,
  type PromptOverrides,
  type PromptOverridesPatch,
  type SharedSettings,
} from '@patch/wire';

/** The migration that turned the legacy prompt fields into overrides; stored in `settings-state.json`. */
export const PROMPT_MIGRATION_VERSION = 1;

/** What an override records as the default it was made against. */
export function hashPromptText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** `tool.<name>` is a tool's description and so lives in `toolPromptOverrides`; `tool.<name>.<param>` is a parameter and has no legacy home. */
function legacyToolName(id: string, prefix: string): string | undefined {
  if (!id.startsWith(prefix)) return undefined;
  const name = id.slice(prefix.length);
  return name === '' || name.includes('.') ? undefined : name;
}

/** The text a prompt has with no edit, when this server knows it. Tool defaults live in the catalogue. */
function defaultTextFor(id: string, catalogue: PromptCatalogue): string | undefined {
  if (catalogue.has(id)) return catalogue.get(id).default;
  const legacy = LEGACY_PROMPT_FIELDS.find((f) => f.kind === 'text' && f.id === id);
  return legacy?.kind === 'text' ? legacy.defaultText : undefined;
}

/**
 * Why a save is refused: one line per problem, each naming its prompt. `explicit` is the ids the
 * caller named in `promptOverrides` itself (those must exist); ids that came from a legacy write
 * are checked against their entry only when the catalogue has it.
 */
export function promptOverrideProblems(
  patch: PromptOverridesPatch,
  catalogue: PromptCatalogue,
  explicit: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  for (const [id, override] of Object.entries(patch)) {
    if (override === null) continue;
    if (!catalogue.has(id)) {
      if (explicit.has(id)) problems.push(`${id}: there is no prompt with that id`);
      continue;
    }
    for (const problem of promptTextProblems(catalogue.get(id), override.text)) {
      problems.push(`${id}: ${problem}`);
    }
  }
  return problems;
}

/**
 * `overrides` with `patch` merged in by id (`null` deletes). Text equal to the default deletes the
 * override, so an edit never freezes an old default.
 */
export function mergePromptOverrides(
  overrides: PromptOverrides,
  patch: PromptOverridesPatch,
  catalogue: PromptCatalogue,
): PromptOverrides {
  const merged = { ...overrides };
  for (const [id, override] of Object.entries(patch)) {
    if (override === null || override.text === defaultTextFor(id, catalogue)) delete merged[id];
    else merged[id] = override;
  }
  return merged;
}

const editedOverride = (
  id: string,
  text: string,
  now: number,
  catalogue: PromptCatalogue,
): PromptOverride => ({
  text,
  baseHash: hashPromptText(defaultTextFor(id, catalogue) ?? ''),
  editedAt: now,
});

/** The overrides that hold the tools' descriptions, by tool name. */
function toolDescriptions(overrides: PromptOverrides, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, o] of Object.entries(overrides)) {
    const name = legacyToolName(id, prefix);
    if (name !== undefined && o.text !== '') out[name] = o.text;
  }
  return out;
}

type Legacy = Partial<SharedSettings>;

/** The legacy fields as the overrides say they are: what an older host and the phone APK read. */
export function deriveLegacyFields(overrides: PromptOverrides): Legacy {
  const out: Record<string, unknown> = {};
  for (const f of LEGACY_PROMPT_FIELDS) {
    if (f.kind === 'text') out[f.field] = overrides[f.id]?.text ?? f.defaultText;
    else if (f.kind === 'nullable') out[f.field] = overrides[f.id]?.text ?? null;
    else out[f.field] = toolDescriptions(overrides, f.idPrefix);
  }
  return out as Legacy;
}

/**
 * The overrides a settings file written before the catalogue holds: each legacy field that differs
 * from its default, made against today's default. Overrides already present win.
 */
export function migrateLegacyFields(
  settings: Legacy,
  existing: PromptOverrides,
  now: number,
  catalogue: PromptCatalogue,
): PromptOverrides {
  const patch: Record<string, PromptOverride> = {};
  for (const f of LEGACY_PROMPT_FIELDS) {
    const value = settings[f.field] as unknown;
    if (f.kind === 'record') {
      for (const [name, text] of Object.entries((value ?? {}) as Record<string, string>)) {
        const id = `${f.idPrefix}${name}`;
        if (text !== '') patch[id] = editedOverride(id, text, now, catalogue);
      }
    } else if (typeof value === 'string') {
      if (f.kind === 'text' && value === f.defaultText) continue;
      patch[f.id] = editedOverride(f.id, value, now, catalogue);
    }
  }
  const missing = Object.fromEntries(
    Object.entries(patch).filter(([id]) => existing[id] === undefined),
  );
  return mergePromptOverrides(existing, missing, catalogue);
}

/**
 * The patch to `promptOverrides` that a write to legacy fields means. A field that already holds
 * the value written changes nothing, so a surface that sends its whole form back leaves edited-at
 * and the baseline of every prompt it did not touch alone.
 */
export function writeThroughLegacy(
  written: Legacy,
  current: PromptOverrides,
  now: number,
  catalogue: PromptCatalogue,
): PromptOverridesPatch {
  const patch: PromptOverridesPatch = {};
  const derived = deriveLegacyFields(current);
  for (const f of LEGACY_PROMPT_FIELDS) {
    if (!(f.field in written)) continue;
    const value = written[f.field] as unknown;
    if (f.kind === 'record') {
      const next = (value ?? {}) as Record<string, string>;
      const held = (derived[f.field] ?? {}) as Record<string, string>;
      for (const [name, text] of Object.entries(next)) {
        if (held[name] !== text) {
          const id = `${f.idPrefix}${name}`;
          patch[id] = editedOverride(id, text, now, catalogue);
        }
      }
      // The old field was replaced whole, so a tool left out of it is a tool reset.
      for (const name of Object.keys(held)) {
        if (!(name in next)) patch[`${f.idPrefix}${name}`] = null;
      }
    } else if (value === null) {
      if (derived[f.field] !== null) patch[f.id] = null;
    } else if (typeof value === 'string' && value !== derived[f.field]) {
      patch[f.id] =
        f.kind === 'text' && value === f.defaultText
          ? null
          : editedOverride(f.id, value, now, catalogue);
    }
  }
  return patch;
}

/** The names of the legacy fields, to take them out of a patch once they have been written through. */
export const LEGACY_FIELD_NAMES: ReadonlySet<string> = new Set(
  LEGACY_PROMPT_FIELDS.map((f) => f.field as string),
);
