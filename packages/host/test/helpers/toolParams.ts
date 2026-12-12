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
