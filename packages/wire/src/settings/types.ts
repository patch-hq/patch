// The shapes of the settings definition: what an entry is, and how a page is
// built from entries. Plain data; nothing here renders.

import type { ExperimentalFeatureKey, SharedSettings } from '../events.js';

/**
 * Which app shows a row. `desktop` is the Electron app, which is the web app
 * plus the rows only it can offer, so a `web` row shows there too.
 */
export type Platform = 'web' | 'desktop' | 'phone';

/** What follows a number in its row. */
export type Unit = 'seconds' | 'minutes' | 'days' | 'messages' | 'USD' | 'ms' | '%';

// ---- paths into SharedSettings ----

/** Every dotted path into the settings. Objects are walked; arrays and records are leaves. */
type Dotted<T> = T extends readonly unknown[]
  ? never
  : T extends object
    ? string extends keyof T
      ? never
      : {
          [K in keyof T & string]: K | `${K}.${Dotted<NonNullable<T[K]>>}`;
        }[keyof T & string]
    : never;

export type SettingPath = Dotted<SharedSettings>;

export type PathValue<T, P extends string> = P extends `${infer K}.${infer R}`
  ? K extends keyof T
    ? PathValue<NonNullable<T[K]>, R>
    : never
  : P extends keyof T
    ? T[P]
    : never;

type PathsHolding<V> = {
  [P in SettingPath]: NonNullable<PathValue<SharedSettings, P>> extends V ? P : never;
}[SettingPath];

export type BooleanPath = PathsHolding<boolean>;
export type NumberPath = PathsHolding<number>;
export type StringPath = PathsHolding<string>;
export type ChoicePath = PathsHolding<string | number | boolean>;
export type ValueAt<P extends SettingPath> = NonNullable<PathValue<SharedSettings, P>>;

// ---- entries ----

/** Where and when a row shows. Absent fields mean everywhere, always. */
export interface Where {
  platforms?: readonly Platform[] | undefined;
  /** Shown only while this experimental switch is on. */
  experimental?: ExperimentalFeatureKey | undefined;
  /** Shown only while this holds. */
  when?: ((s: SharedSettings) => boolean) | undefined;
  /** Shown but not editable while this holds. */
  disabledWhen?: ((s: SharedSettings) => boolean) | undefined;
}

/** A line under the label: fixed, or computed from the settings (null shows nothing). */
export type Hint = string | ((s: SharedSettings) => string | null);

interface Labelled extends Where {
  label: string;
  hint?: Hint | undefined;
}

export interface ToggleEntry extends Labelled {
  kind: 'toggle';
  path: BooleanPath;
  /** What an absent value means. Required for an optional key. */
  default?: boolean | undefined;
  /** Turning it on opens this choice instead of saving; the choice saves the setting with it. */
  setup?: 'voice' | undefined;
}

export interface ChoiceOption {
  value: string | number | boolean;
  label: string;
  hint?: string | undefined;
  /** Choosing this asks first; the person must confirm before it is saved. */
  confirm?: { title: string; message: string; action: string } | undefined;
}

export interface ChoiceEntry extends Labelled {
  kind: 'choice';
  path: ChoicePath;
  options: readonly ChoiceOption[] | ((s: SharedSettings) => readonly ChoiceOption[]);
  default?: string | number | boolean | undefined;
  /** A deliberate per-app look, recorded here and never in a page. */
  control?: { web?: 'select' | 'pills' | 'slider'; phone?: 'chips' | 'picker' } | undefined;
}

export interface NumberEntry extends Labelled {
  kind: 'number';
  path: NumberPath;
  unit?: Unit | undefined;
  /** From the schema unless overridden. */
  min?: number | undefined;
  max?: number | undefined;
  integer: boolean;
  step?: number | undefined;
  /** What an absent value means. Required for an optional key. */
  default?: number | null | undefined;
  /** One value that means "off", shown as its own switch beside the field (cleanup 0 = Never); `null` for a key that is cleared rather than zeroed. */
  off?: { value: number | null; label: string } | undefined;
}

export interface TextEntry extends Labelled {
  kind: 'text';
  path: StringPath;
  multiline?: boolean | undefined;
  /** From the schema: true when it takes no empty text. */
  required: boolean;
  maxLength?: number | undefined;
}

export interface TimeEntry extends Labelled {
  kind: 'time';
  path: StringPath;
}

/** A model, shown by its name from the shared catalogue, never by id. */
export interface ModelEntry extends Labelled {
  kind: 'model';
  path: StringPath;
}

/** A link row to Settings → Prompts. */
export interface PromptEntry extends Where {
  kind: 'prompt';
  promptId: string;
  title: string;
  emptyLabel?: string | undefined;
}

/**
 * Anything the generic rows cannot draw. `custom` is shared; `local` is a
 * preference that lives on one device. Each app supplies the component.
 */
export interface CustomEntry extends Where {
  kind: 'custom' | 'local';
  label?: string | undefined;
  /** The settings its component draws under names of their own, so search finds each. */
  rows?: readonly string[] | ((s: SharedSettings) => readonly string[]) | undefined;
}

export type SettingEntry =
  | ToggleEntry
  | ChoiceEntry
  | NumberEntry
  | TextEntry
  | TimeEntry
  | ModelEntry
  | PromptEntry
  | CustomEntry;

export type GenericEntry = Exclude<SettingEntry, PromptEntry | CustomEntry>;

// ---- pages ----

export type SettingsGroup = 'Setup' | 'Agents' | 'Voice' | 'Advanced' | 'App';

export interface SettingsSection<Id extends string = string> {
  title?: string;
  entries: readonly Id[];
}

export interface SettingsPage<Id extends string = string> {
  id: string;
  title: string;
  group: SettingsGroup;
  intro: string;
  /** The page shows only while this experimental switch is on. */
  experimental?: ExperimentalFeatureKey;
  platforms?: readonly Platform[];
  /** Other addresses that land here. */
  aliases?: readonly string[];
  sections: readonly SettingsSection<Id>[];
}
