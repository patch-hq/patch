// Open enums: a list of values that is expected to grow (spec/03 § Forward
// compatibility).
//
// A closed `z.enum` refuses a value it has never heard of, which is right for a
// set that can never change and wrong for one that will: the day a newer build
// adds a speech engine, every older reader refuses the whole frame carrying it
// (2026-11-30, `ttsBackend: 'openai'` reaching hosts that only knew two engines).
//
// An open enum accepts any non-empty string. A value this build knows comes
// through typed as itself. A value it does not know comes through UNCHANGED —
// so it round-trips when a reader writes the object back — but typed as
// `UnknownEnumValue`, which no code that expects a known value will accept. The
// compiler therefore makes every reader decide, explicitly, what "a value I do
// not know" means where it uses one: usually show it as unknown and say this
// app needs an update. Nothing is guessed, and each unknown value is counted in
// `wireCompatStats()` so the diagnostics screen reports it.

import { z } from 'zod';

declare const unknownEnumBrand: unique symbol;

/** A value of an open enum this build does not know: the raw string, branded. */
export type UnknownEnumValue = string & { readonly [unknownEnumBrand]: true };

/** The type an open enum decodes to: one of its known values, or an unknown one. */
export type Open<T extends string> = T | UnknownEnumValue;

type Sink = (path: readonly (string | number)[], value: string) => void;
let sink: Sink | null = null;

/**
 * Run `fn` with unknown open-enum values reported to `report`. Used by
 * `decodeCompat` to count them; any other parse just lets them through.
 */
export function collectUnknownEnumValues<R>(report: Sink, fn: () => R): R {
  const prev = sink;
  sink = report;
  try {
    return fn();
  } finally {
    sink = prev;
  }
}

export type OpenEnumSchema<T extends [string, ...string[]]> = z.ZodEffects<
  z.ZodString,
  Open<T[number]>,
  string
> & {
  /** The values this build knows, in declaration order. */
  readonly options: T;
  /** `{ value: value }` for the known values, like `z.enum(...).enum`. */
  readonly enum: { [K in T[number]]: K };
  /** Marker read by the compatibility contract (compatContract.ts). */
  readonly openEnum: true;
  /** True when `value` is one this build knows. */
  isKnown(value: string): value is T[number];
};

export function openEnum<const T extends [string, ...string[]]>(
  values: T,
  opts: {
    /**
     * Values this build knows are WRONG here, refused like a closed enum would:
     * a phone's dictation engine is never the computer-only `local`. Open is
     * for values from the future, not a way round a check that still holds.
     */
    refuse?: readonly string[];
  } = {},
): OpenEnumSchema<T> {
  const known = new Set<string>(values);
  const refused = new Set<string>(opts.refuse ?? []);
  const schema = z
    .string()
    .min(1)
    .transform((value, ctx): Open<T[number]> => {
      if (refused.has(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${value} is not allowed here (expected ${values.join(' | ')})`,
        });
        return z.NEVER;
      }
      if (!known.has(value)) sink?.(ctx.path, value);
      return value as Open<T[number]>;
    });
  const enumObject = Object.fromEntries(values.map((v) => [v, v])) as { [K in T[number]]: K };
  return Object.assign(schema, {
    options: values,
    enum: enumObject,
    openEnum: true as const,
    isKnown: (value: string): value is T[number] => known.has(value),
  });
}

/** True when `schema` was made by `openEnum`. */
export function isOpenEnum(schema: unknown): schema is OpenEnumSchema<[string, ...string[]]> {
  return (
    typeof schema === 'object' &&
    schema !== null &&
    (schema as { openEnum?: unknown }).openEnum === true
  );
}

/**
 * `value` as one this build can act on, or a refusal that names it and says
 * what would make it usable. For the point where a host must USE a decoded
 * value (run an engine, call a provider): it is never swapped for another.
 */
export function requireKnown<T extends [string, ...string[]]>(
  schema: OpenEnumSchema<T>,
  value: string,
  what: string,
): T[number] {
  if (schema.isKnown(value)) return value;
  throw new Error(
    `${what} ${value} was set on a newer version of Patch, and this host does not know it. Update this host to use it.`,
  );
}

/**
 * Order two build versions (`1.1.2890`): negative when `a` is older, 0 when the
 * same, positive when newer, null when either cannot be read — which callers
 * must treat as "cannot tell", never as equal.
 */
export function compareBuildVersions(a: string | undefined, b: string | undefined): number | null {
  const parse = (v: string | undefined): number[] | null => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa === null || pb === null) return null;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}
