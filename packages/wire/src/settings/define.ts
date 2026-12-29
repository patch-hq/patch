// Builders for entries. Each checks its path against the schema, so a wrong
// path, a wrong value type or a missing default fails here, loudly, when the
// definition loads. Limits come from the schema; none is restated.

import type { SharedSettings } from '../events.js';
import { isOptionalAt, limitsAt, schemaAt } from './schema.js';
import type {
  BooleanPath,
  ChoiceEntry,
  ChoiceOption,
  ChoicePath,
  CustomEntry,
  ModelEntry,
  NumberEntry,
  NumberPath,
  Platform,
  PromptEntry,
  StringPath,
  TextEntry,
  TimeEntry,
  ToggleEntry,
  ValueAt,
  Where,
} from './types.js';

type Spec<E, Own extends keyof E = never> = Omit<E, 'kind' | 'path' | Own>;

function needsDefault(path: string, given: unknown): void {
  if (given === undefined && isOptionalAt(path as never)) {
    throw new Error(`settings: ${path} may be absent, so its entry needs a default`);
  }
}

export function toggle<P extends BooleanPath>(e: Spec<ToggleEntry> & { path: P }): ToggleEntry {
  needsDefault(e.path, e.default);
  return { kind: 'toggle', ...e };
}

export function choice<P extends ChoicePath>(
  e: Spec<ChoiceEntry, 'options' | 'default'> & {
    path: P;
    options:
      | readonly {
          value: ValueAt<P>;
          label: string;
          hint?: string;
          confirm?: ChoiceOption['confirm'];
        }[]
      | ((s: SharedSettings) => readonly {
          value: ValueAt<P>;
          label: string;
          hint?: string;
          confirm?: ChoiceOption['confirm'];
        }[]);
    default?: ValueAt<P>;
  },
): ChoiceEntry {
  needsDefault(e.path, e.default);
  return { kind: 'choice', ...e };
}

export function number<P extends NumberPath>(
  e: Spec<NumberEntry, 'integer'> & { path: P },
): NumberEntry {
  needsDefault(e.path, e.default);
  const limits = limitsAt(e.path);
  let min = e.min;
  if (min === undefined && limits.min !== undefined) {
    if (limits.minExclusive && !limits.integer) {
      throw new Error(`settings: ${e.path} has an exclusive minimum, so its entry needs a min`);
    }
    min = limits.minExclusive ? limits.min + 1 : limits.min;
  }
  return {
    kind: 'number',
    ...e,
    integer: limits.integer,
    min,
    max: e.max ?? limits.max,
  };
}

export function text<P extends StringPath>(
  e: Spec<TextEntry, 'required' | 'maxLength'> & { path: P },
): TextEntry {
  const limits = limitsAt(e.path);
  return {
    kind: 'text',
    ...e,
    required: (limits.minLength ?? 0) > 0,
    maxLength: limits.maxLength,
  };
}

export function time<P extends StringPath>(e: Spec<TimeEntry> & { path: P }): TimeEntry {
  schemaAt(e.path);
  return { kind: 'time', ...e };
}

export function model<P extends StringPath>(e: Spec<ModelEntry> & { path: P }): ModelEntry {
  schemaAt(e.path);
  return { kind: 'model', ...e };
}

export function prompt(e: Omit<PromptEntry, 'kind'>): PromptEntry {
  return { kind: 'prompt', ...e };
}

type Own<P> = Omit<CustomEntry, 'kind' | 'platforms'> & { platforms?: P };

/** Kept literal, so `CustomIdsFor` can read which apps the entry is for. */
export function custom<const P extends readonly Platform[] | undefined = undefined>(
  e: Own<P> = {},
): Omit<CustomEntry, 'kind' | 'platforms'> & { kind: 'custom'; platforms: P } {
  return { kind: 'custom', ...e, platforms: e.platforms as P };
}

export function local<const P extends readonly Platform[] | undefined = undefined>(
  e: Own<P> = {},
): Omit<CustomEntry, 'kind' | 'platforms'> & { kind: 'local'; platforms: P } {
  return { kind: 'local', ...e, platforms: e.platforms as P };
}

export type { Where };
