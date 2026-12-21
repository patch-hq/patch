// What the settings schema itself says about a path: the bounds, and the check
// a value must pass. Entries take their limits from here, so a limit is stated
// once, in the schema.

import { z } from 'zod';
import { SharedSettings } from '../events.js';
import type { SettingPath } from './types.js';

export interface Limits {
  min?: number;
  max?: number;
  /** The minimum is not itself allowed (`positive()`). */
  minExclusive: boolean;
  integer: boolean;
  minLength?: number;
  maxLength?: number;
}

function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return unwrap(schema.unwrap());
  }
  if (schema instanceof z.ZodDefault) return unwrap(schema._def.innerType);
  if (schema instanceof z.ZodEffects) return unwrap(schema.innerType());
  return schema;
}

export function schemaAt(path: SettingPath): z.ZodTypeAny {
  let node: z.ZodTypeAny = SharedSettings;
  for (const key of path.split('.')) {
    const inner = unwrap(node);
    if (!(inner instanceof z.ZodObject)) throw new Error(`settings: ${path} is not in the schema`);
    const next = (inner.shape as Record<string, z.ZodTypeAny | undefined>)[key];
    if (next === undefined) throw new Error(`settings: ${path} is not in the schema`);
    node = next;
  }
  return node;
}

/** Whether the key may be absent: its entry then needs a `default`. */
export function isOptionalAt(path: SettingPath): boolean {
  return schemaAt(path) instanceof z.ZodOptional;
}

export function limitsAt(path: SettingPath): Limits {
  const inner = unwrap(schemaAt(path));
  const limits: Limits = { minExclusive: false, integer: false };
  if (inner instanceof z.ZodNumber) {
    for (const c of inner._def.checks) {
      if (c.kind === 'int') limits.integer = true;
      if (c.kind === 'min') {
        limits.min = c.value;
        limits.minExclusive = !c.inclusive;
      }
      if (c.kind === 'max') limits.max = c.value;
    }
  } else if (inner instanceof z.ZodString) {
    for (const c of inner._def.checks) {
      if (c.kind === 'min') limits.minLength = c.value;
      if (c.kind === 'max') limits.maxLength = c.value;
    }
  }
  return limits;
}
