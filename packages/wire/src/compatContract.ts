// The wire compatibility contract (spec/03 § Compatibility contract).
//
// Every build still allowed to connect has to keep reading what the current
// build sends, and the current build has to keep reading what they send. The
// contract is the record of what those builds understand: every path of every
// event, with its type, whether it may be absent and, for a list of values,
// which values. It is committed (`packages/wire/compat/contract.json`) and a
// test checks the schemas in this tree against it, so a change that would break
// a supported build fails CI instead of failing on someone's phone.
//
// The contract only grows while the minimum protocol stays put: an added event,
// an added optional field and a value added to an open enum are recorded; any
// change to what an older build relies on is a break. It is reset to the
// current schemas only when the minimum protocol is raised, which is the moment
// the builds that relied on the old shape are told to update.

import { z } from 'zod';
import { isOpenEnum } from './openEnum.js';

/** One path's shape: `kind`, and whether it may be absent or null. */
export interface PathShape {
  kind: string;
  optional?: true;
  nullable?: true;
  /** For `enum` and `open-enum`: the values, in declaration order. */
  values?: string[];
}

/** Path → shape. Paths look like `chat.state:settings.voiceConfig.deviceAnswer`. */
export type Shapes = Record<string, PathShape>;

export interface Contract {
  /** The lowest protocol a peer may speak; raising it is what resets the contract. */
  minProtocol: number;
  /** The build the contract was started from, for the reader's benefit. */
  since: string;
  paths: Shapes;
}

type Def = { typeName?: string } & Record<string, unknown>;
const defOf = (s: z.ZodTypeAny): Def => s._def as Def;

/** Every path of `schema` (the whole `WireEvent` union, normally) and its shape. */
export function shapesOf(schema: z.ZodTypeAny): Shapes {
  const out: Shapes = {};
  const def = defOf(schema);
  if (def.typeName !== 'ZodDiscriminatedUnion') throw new Error('expected the WireEvent union');
  for (const option of def.options as z.ZodTypeAny[]) {
    const type = literalOf((option as z.AnyZodObject).shape.type);
    if (type === undefined) throw new Error('an event without a literal type');
    out[`${type}:`] = { kind: 'event' };
    walkObjectFields(option as z.AnyZodObject, `${type}:`, out, [], new Set(['type']));
  }
  return out;
}

function literalOf(s: z.ZodTypeAny | undefined): string | undefined {
  if (s === undefined) return undefined;
  const def = defOf(s);
  return def.typeName === 'ZodLiteral' && typeof def.value === 'string' ? def.value : undefined;
}

function join(prefix: string, key: string): string {
  return prefix.endsWith(':') ? `${prefix}${key}` : `${prefix}.${key}`;
}

function walkObjectFields(
  obj: z.AnyZodObject,
  prefix: string,
  out: Shapes,
  stack: z.ZodTypeAny[],
  skip: Set<string> = new Set(),
): void {
  for (const [key, child] of Object.entries(obj.shape as Record<string, z.ZodTypeAny>)) {
    if (skip.has(key)) continue;
    walk(child, join(prefix, key), out, stack);
  }
}

/** Unwrap optional/nullable/default/effects layers, noting what they allow. */
function unwrap(s: z.ZodTypeAny): { inner: z.ZodTypeAny; optional: boolean; nullable: boolean } {
  let optional = false;
  let nullable = false;
  let cur = s;
  for (;;) {
    if (isOpenEnum(cur)) break;
    const def = defOf(cur);
    switch (def.typeName) {
      case 'ZodOptional':
      case 'ZodDefault':
        optional = true;
        cur = def.innerType as z.ZodTypeAny;
        continue;
      case 'ZodNullable':
        nullable = true;
        cur = def.innerType as z.ZodTypeAny;
        continue;
      case 'ZodCatch':
      case 'ZodReadonly':
        cur = def.innerType as z.ZodTypeAny;
        continue;
      case 'ZodBranded':
        cur = def.type as z.ZodTypeAny;
        continue;
      case 'ZodEffects':
        cur = def.schema as z.ZodTypeAny;
        continue;
      case 'ZodPipeline':
        cur = def.in as z.ZodTypeAny;
        continue;
      case 'ZodLazy':
        cur = (def.getter as () => z.ZodTypeAny)();
        continue;
    }
    break;
  }
  return { inner: cur, optional, nullable };
}

function walk(schema: z.ZodTypeAny, path: string, out: Shapes, stack: z.ZodTypeAny[]): void {
  const { inner, optional, nullable } = unwrap(schema);
  const put = (shape: PathShape): void => {
    out[path] = {
      ...shape,
      ...(optional ? { optional: true as const } : {}),
      ...(nullable ? { nullable: true as const } : {}),
    };
  };
  if (stack.includes(inner)) {
    put({ kind: 'recursive' });
    return;
  }
  if (isOpenEnum(inner)) {
    put({ kind: 'open-enum', values: [...inner.options] });
    return;
  }
  const def = defOf(inner);
  const next = [...stack, inner];
  switch (def.typeName) {
    case 'ZodString':
    case 'ZodNumber':
    case 'ZodBigInt':
    case 'ZodBoolean':
    case 'ZodDate':
    case 'ZodNull':
    case 'ZodUndefined':
    case 'ZodAny':
    case 'ZodUnknown':
    case 'ZodNever':
    case 'ZodNaN':
      put({ kind: (def.typeName as string).slice(3).toLowerCase() });
      return;
    case 'ZodLiteral':
      put({ kind: `literal:${JSON.stringify(def.value)}` });
      return;
    case 'ZodEnum':
      put({ kind: 'enum', values: [...(def.values as string[])] });
      return;
    case 'ZodNativeEnum':
      put({
        kind: 'enum',
        values: Object.values(def.values as Record<string, string | number>).map(String),
      });
      return;
    case 'ZodObject':
      put({ kind: 'object' });
      walkObjectFields(inner as z.AnyZodObject, path, out, next);
      return;
    case 'ZodArray':
      put({ kind: 'array' });
      walk(def.type as z.ZodTypeAny, `${path}[]`, out, next);
      return;
    case 'ZodSet':
      put({ kind: 'set' });
      walk(def.valueType as z.ZodTypeAny, `${path}[]`, out, next);
      return;
    case 'ZodRecord':
    case 'ZodMap':
      put({ kind: 'record' });
      walk(def.keyType as z.ZodTypeAny, `${path}{key}`, out, next);
      walk(def.valueType as z.ZodTypeAny, `${path}{}`, out, next);
      return;
    case 'ZodTuple':
      put({ kind: 'tuple' });
      (def.items as z.ZodTypeAny[]).forEach((item, i) => walk(item, `${path}[${i}]`, out, next));
      return;
    case 'ZodIntersection':
      put({ kind: 'object' });
      walkMerged(def.left as z.ZodTypeAny, path, out, next);
      walkMerged(def.right as z.ZodTypeAny, path, out, next);
      return;
    case 'ZodDiscriminatedUnion': {
      put({ kind: `union:${String(def.discriminator)}` });
      for (const option of def.options as z.AnyZodObject[]) {
        const key = literalOf(option.shape[def.discriminator as string]) ?? '?';
        walkObjectFields(
          option,
          `${path}|${String(def.discriminator)}=${key}`,
          out,
          next,
          new Set([def.discriminator as string]),
        );
      }
      return;
    }
    case 'ZodUnion': {
      const options = def.options as z.ZodTypeAny[];
      const literals = options.map((o) => literalOf(unwrap(o).inner));
      if (literals.every((l) => l !== undefined)) {
        put({ kind: 'enum', values: literals as string[] });
        return;
      }
      put({ kind: `union:${options.length}` });
      options.forEach((o, i) => walk(o, `${path}|${i}`, out, next));
      return;
    }
    default:
      put({ kind: String(def.typeName ?? 'unknown') });
  }
}

/** An intersection side's fields go straight onto the path. */
function walkMerged(s: z.ZodTypeAny, path: string, out: Shapes, stack: z.ZodTypeAny[]): void {
  const { inner } = unwrap(s);
  if (defOf(inner).typeName === 'ZodObject') {
    walkObjectFields(inner as z.AnyZodObject, path, out, stack);
  } else walk(inner, path, out, stack);
}

// ---------------------------------------------------------------------------

/** A change that would break a build the contract still covers. */
export interface Break {
  path: string;
  why: string;
}

function parentOf(path: string): string | null {
  // `ev:` → null; `ev:a` → `ev:`; `ev:a.b` → `ev:a`; `ev:a[]` / `ev:a{}` /
  // `ev:a{key}` / `ev:a|k=v` → `ev:a`. The event name itself has dots, so
  // only what follows its `:` is split.
  const colon = path.indexOf(':');
  const event = path.slice(0, colon + 1);
  const rest = path.slice(colon + 1);
  if (rest === '') return null;
  const m = /^(.*)(?:\.[^.[{|]+|\[\d*\]|\{key\}|\{\}|\|[^.[{|]+)$/.exec(rest);
  return m === null ? event : `${event}${m[1] ?? ''}`;
}

/**
 * What in `now` would break a build that reads or writes `contract`. An empty
 * list means every build the contract covers still works with this one.
 */
export function breaksAgainst(contract: Shapes, now: Shapes): Break[] {
  const breaks: Break[] = [];
  for (const [path, was] of Object.entries(contract)) {
    const is = now[path];
    if (is === undefined) {
      // A removed optional field: older senders may still send it, which a
      // newer reader ignores. A removed required one, or a removed event,
      // leaves an older build waiting for something that never comes.
      const parentGone = (() => {
        const p = parentOf(path);
        return p !== null && now[p] === undefined;
      })();
      if (parentGone) continue; // reported at the parent
      if (was.kind === 'event') breaks.push({ path, why: 'event removed' });
      else if (!was.optional) breaks.push({ path, why: 'required field removed' });
      continue;
    }
    breaks.push(...shapeBreaks(path, was, is));
  }
  for (const [path, is] of Object.entries(now)) {
    if (contract[path] !== undefined) continue;
    const parent = parentOf(path);
    // A path under something that is itself new is judged by that new thing.
    if (parent !== null && contract[parent] === undefined) continue;
    if (is.kind === 'event') continue;
    // A new member of a union is new shape, not a new field.
    if (/\|[^.[{|]+$/.test(path)) continue;
    if (!is.optional && contract[parent ?? ''] !== undefined) {
      const parentShape = contract[parent ?? ''];
      // Array items, record values and tuple slots are not fields that may be absent.
      if (parentShape?.kind === 'object' || parentShape?.kind === 'event') {
        breaks.push({ path, why: 'new field is required; older senders do not send it' });
      }
    }
  }
  return breaks;
}

function shapeBreaks(path: string, was: PathShape, is: PathShape): Break[] {
  const out: Break[] = [];
  if (was.optional && !is.optional)
    out.push({ path, why: 'optional became required; older senders may leave it out' });
  if (!was.optional && is.optional && was.kind !== 'event')
    out.push({ path, why: 'required became optional; older readers expect it' });
  if (was.nullable !== is.nullable)
    out.push({
      path,
      why: is.nullable ? 'null now allowed; older readers refuse it' : 'null no longer allowed',
    });
  const enumLike = (k: string) => k === 'enum' || k === 'open-enum';
  if (enumLike(was.kind) && enumLike(is.kind)) {
    const before = new Set(was.values ?? []);
    const after = new Set(is.values ?? []);
    const removed = [...before].filter((v) => !after.has(v));
    const added = [...after].filter((v) => !before.has(v));
    if (removed.length > 0)
      out.push({
        path,
        why: `values removed (${removed.join(', ')}); older senders still send them`,
      });
    // A value added to a list older builds read as closed refuses the whole frame there.
    if (added.length > 0 && was.kind === 'enum')
      out.push({
        path,
        why: `values added to a closed list (${added.join(', ')}); older readers refuse them. Make the list open (openEnum) first, and add values once the minimum protocol has passed that change`,
      });
    if (was.kind === 'open-enum' && is.kind === 'enum')
      out.push({
        path,
        why: 'an open list became closed; older senders may send values it refuses',
      });
    return out;
  }
  if (was.kind !== is.kind) out.push({ path, why: `type changed from ${was.kind} to ${is.kind}` });
  return out;
}

/**
 * The contract with `now`'s additions recorded. Only called once
 * `breaksAgainst` is empty: what older builds rely on is never rewritten, and a
 * closed list stays recorded closed (older builds read it that way) even when
 * this build has opened it.
 */
export function extendContract(contract: Shapes, now: Shapes): Shapes {
  const out: Shapes = { ...contract };
  for (const [path, is] of Object.entries(now)) {
    const was = out[path];
    if (was === undefined) out[path] = is;
    else if (was.kind === 'open-enum' && is.kind === 'open-enum') {
      const values = [...(was.values ?? [])];
      for (const v of is.values ?? []) if (!values.includes(v)) values.push(v);
      out[path] = { ...was, values };
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
