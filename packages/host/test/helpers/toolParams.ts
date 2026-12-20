// The descriptions in a tool's input schema, by path, read off the zod definition the MCP server
// registered: `evidence[].kind` is the `kind` field of each item of the `evidence` array.

type ZodLike = { _def: Record<string, unknown> };

export interface ParamDescription {
  path: string;
  description: string;
}

export function paramList(
  schema: unknown,
  path = '',
  out: ParamDescription[] = [],
): ParamDescription[] {
  let node = schema as ZodLike | undefined;
  while (node && node._def) {
    const def = node._def;
    const description = def['description'];
    if (typeof description === 'string') out.push({ path, description });
    const inner = def['innerType'] ?? def['schema'];
    if (inner) {
      node = inner as ZodLike;
      continue;
    }
    if (def['typeName'] === 'ZodArray') {
      paramList(def['type'], `${path}[]`, out);
    } else if (def['typeName'] === 'ZodObject') {
      const shape = (def['shape'] as () => Record<string, unknown>)();
      for (const [k, v] of Object.entries(shape)) {
        paramList(v, path === '' ? k : `${path}.${k}`, out);
      }
    }
    return out;
  }
  return out;
}

const WRAPPERS = new Set(['ZodOptional', 'ZodDefault', 'ZodNullable', 'ZodEffects', 'ZodBranded']);

function typeText(node: ZodLike): string {
  const def = node._def;
  const name = def['typeName'] as string;
  if (WRAPPERS.has(name))
    return typeText((def['innerType'] ?? def['schema'] ?? def['type']) as ZodLike);
  if (name === 'ZodArray') {
    const item = typeText(def['type'] as ZodLike);
    return item.includes(' | ') ? `(${item})[]` : `${item}[]`;
  }
  if (name === 'ZodUnion') {
    return [...new Set((def['options'] as ZodLike[]).map(typeText))].join(' | ');
  }
  if (name === 'ZodEnum' || name === 'ZodNativeEnum') return 'string';
  if (name === 'ZodObject' || name === 'ZodRecord') return 'object';
  return name.replace(/^Zod/, '').toLowerCase();
}

function isOptional(node: ZodLike): boolean {
  const name = node._def['typeName'] as string;
  if (name === 'ZodOptional' || name === 'ZodDefault') return true;
  const inner = (node._def['innerType'] ?? node._def['schema']) as ZodLike | undefined;
  return WRAPPERS.has(name) && inner !== undefined && isOptional(inner);
}

/** A tool's parameters as a compact signature: `prompt: string, title?: string`. */
export function signature(schema: unknown): string {
  const node = schema as ZodLike | undefined;
  const shape = node?._def['shape'] as (() => Record<string, ZodLike>) | undefined;
  const entries = Object.entries(shape?.() ?? {});
  if (entries.length === 0) return '(no params)';
  return entries.map(([k, v]) => `${k}${isOptional(v) ? '?' : ''}: ${typeText(v)}`).join(', ');
}
