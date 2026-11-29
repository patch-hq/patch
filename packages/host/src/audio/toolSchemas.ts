// A tool's JSON Schema in each voice provider's own format. The tools' own
// schemas (an MCP server's, or built here) are the one source. They are first
// reduced to one plain shape (types, descriptions, enums, properties, items,
// bounds), resolving `$ref`, `allOf`, `anyOf`/`oneOf` and nullable types, and
// that shape is written out per provider. A schema that cannot be reduced, or
// that a provider cannot take, throws `UnsupportedToolSchema`: the caller leaves
// that tool out of the call and says so; nothing is half-declared.

import type { ToolSchema } from './voiceAgent.js';

type Json = Record<string, unknown>;

export type VoiceProvider = 'elevenlabs' | 'gemini' | 'openai' | 'anthropic' | 'groq';

/** How a provider is named to the user. */
export const VOICE_PROVIDER_LABEL: Record<VoiceProvider, string> = {
  elevenlabs: 'ElevenLabs',
  gemini: 'Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  groq: 'Groq',
};

export class UnsupportedToolSchema extends Error {}

type NodeType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
const NODE_TYPES: readonly string[] = ['string', 'number', 'integer', 'boolean', 'array', 'object'];

/** A schema reduced to what every provider's subset can say. */
interface Node {
  /** Absent when the schema says nothing of the type (any value): only OpenAI takes that. */
  type?: NodeType;
  description?: string;
  nullable?: boolean;
  /** String values only: other enums are described in words. */
  enum?: string[];
  properties?: Record<string, Node>;
  required?: string[];
  items?: Node;
  minimum?: number;
  maximum?: number;
  format?: string;
}

const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const unsupported = (where: string, why: string): never => {
  throw new UnsupportedToolSchema(`${where}: ${why}`);
};

function resolveRef(ref: string, root: Json, where: string): Json {
  const m = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);
  const target = m ? (root[m[1]!] as Json | undefined)?.[m[2]!] : undefined;
  if (!isRecord(target)) return unsupported(where, `cannot resolve ${ref}`);
  return target;
}

/** `allOf` parts folded into one schema: properties and required add up, the narrowest type wins. */
function mergeAllOf(parts: Json[]): Json {
  const out: Json = {};
  for (const p of parts) {
    for (const [k, v] of Object.entries(p)) {
      if (k === 'properties' && isRecord(v) && isRecord(out[k])) {
        out[k] = { ...(out[k] as Json), ...v };
      } else if (k === 'required' && Array.isArray(v) && Array.isArray(out[k])) {
        out[k] = [...new Set([...(out[k] as unknown[]), ...v])];
      } else if (k === 'type' && out[k] === 'integer' && v === 'number') {
        // integer is narrower than number
      } else {
        out[k] = v;
      }
    }
  }
  return out;
}

function words(name: string): string {
  return name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
}

/** A variant said in words, for the alternatives of a union the provider cannot take. */
function say(n: Node): string {
  let s: string;
  if (n.type === 'array') s = `a list of ${n.items ? say(n.items) : 'values'}`;
  else if (n.enum) s = `one of ${n.enum.join(', ')}`;
  else s = n.type === 'integer' ? 'an integer' : `a ${n.type ?? 'value'}`;
  if (n.minimum !== undefined || n.maximum !== undefined) {
    s += ` (${n.minimum ?? '…'} to ${n.maximum ?? '…'})`;
  }
  return s;
}

function reduce(raw: unknown, root: Json, where: string, refs: readonly string[]): Node {
  if (!isRecord(raw)) return unsupported(where, 'not a schema object');
  let s: Json = raw;
  if (typeof s['$ref'] === 'string') {
    const ref = s['$ref'];
    if (refs.includes(ref)) return unsupported(where, `${ref} refers to itself`);
    const { $ref: _r, ...rest } = s;
    return reduce({ ...resolveRef(ref, root, where), ...rest }, root, where, [...refs, ref]);
  }
  if (Array.isArray(s['allOf'])) {
    const { allOf, ...rest } = s;
    const parts = (allOf as unknown[]).map((p) =>
      isRecord(p) && typeof p['$ref'] === 'string'
        ? { ...resolveRef(p['$ref'], root, where), ...p }
        : p,
    );
    if (!parts.every(isRecord)) return unsupported(where, 'allOf holds a non-schema');
    return reduce(mergeAllOf([...parts, rest]), root, where, refs);
  }
  const union = (s['anyOf'] ?? s['oneOf']) as unknown;
  if (Array.isArray(union)) {
    const { anyOf: _a, oneOf: _o, ...rest } = s;
    const all = union.map((v) =>
      isRecord(v) && v['type'] === 'null'
        ? null
        : reduce({ ...rest, ...(v as Json) }, root, where, refs),
    );
    const nullable = all.includes(null);
    const variants = all.filter((v): v is Node => v !== null);
    const first = variants[0];
    if (!first) return unsupported(where, 'a union with no usable variant');
    const sameType = variants.every((v) => v.type === first.type);
    const primitive = first.type !== 'array' && first.type !== 'object';
    let node: Node = { ...first };
    if (sameType && primitive) {
      if (variants.every((v) => v.enum)) node.enum = [...new Set(variants.flatMap((v) => v.enum!))];
      else delete node.enum;
    } else if (variants.length > 1) {
      const others = variants.slice(1).map(say).join(' or ');
      const base = node.description ?? '';
      node = {
        ...node,
        description:
          `${base}${base && !/[.!?]$/.test(base) ? '.' : ''} Also accepts ${others}.`.trim(),
      };
    }
    if (nullable) node.nullable = true;
    return node;
  }

  // A type, or a list of types with null among them.
  let nullable = false;
  let type: unknown = s['type'];
  if (Array.isArray(type)) {
    nullable = type.includes('null');
    const real = type.filter((t) => t !== 'null');
    if (real.length !== 1) return unsupported(where, `type ${JSON.stringify(type)} is a mix`);
    type = real[0];
  }
  if (s['const'] !== undefined && s['enum'] === undefined) s = { ...s, enum: [s['const']] };
  if (type === undefined) {
    if (isRecord(s['properties'])) type = 'object';
    else if (s['items'] !== undefined) type = 'array';
    else if (Array.isArray(s['enum']) && s['enum'].length > 0) {
      type =
        typeof s['enum'][0] === 'number'
          ? 'number'
          : typeof s['enum'][0] === 'boolean'
            ? 'boolean'
            : 'string';
    } else {
      const anything: Node = {};
      if (typeof s['description'] === 'string' && s['description'] !== '')
        anything.description = s['description'];
      return anything;
    }
  }
  if (typeof type !== 'string' || !NODE_TYPES.includes(type)) {
    return unsupported(where, `type ${JSON.stringify(type)} is not one it can take`);
  }
  const node: Node = { type: type as NodeType };
  if (nullable) node.nullable = true;
  const description =
    typeof s['description'] === 'string' && s['description'] !== ''
      ? s['description']
      : typeof s['title'] === 'string' && s['title'] !== ''
        ? s['title']
        : undefined;
  if (description) node.description = description;
  if (Array.isArray(s['enum']) && s['enum'].length > 0) {
    if (type === 'string') node.enum = s['enum'].map(String);
    else {
      const values = `One of: ${s['enum'].join(', ')}.`;
      node.description = node.description ? `${node.description} ${values}` : values;
    }
  }
  if (typeof s['minimum'] === 'number') node.minimum = s['minimum'];
  if (typeof s['maximum'] === 'number') node.maximum = s['maximum'];
  if (typeof s['format'] === 'string' && type === 'string') node.format = s['format'];
  if (type === 'object' && isRecord(s['properties'])) {
    node.properties = Object.fromEntries(
      Object.entries(s['properties']).map(([k, v]) => [k, reduce(v, root, `${where}.${k}`, refs)]),
    );
    if (Array.isArray(s['required'])) {
      node.required = s['required'].filter(
        (k): k is string => typeof k === 'string' && k in node.properties!,
      );
    }
  }
  if (type === 'array' && s['items'] !== undefined) {
    node.items = reduce(s['items'], root, `${where}[]`, refs);
  }
  return node;
}

/** The tool's arguments as an object node; a schema with no `type` but properties, or none at all, is an object. */
function reduceRoot(schema: ToolSchema): Node {
  const rooted = { ...schema, type: schema['type'] ?? 'object' };
  const node = reduce(rooted, schema, 'arguments', []);
  if (node.type !== 'object') return unsupported('arguments', 'not an object');
  return node;
}

// --- per provider -------------------------------------------------------------------

function bounds(n: Node): string {
  if (n.minimum === undefined && n.maximum === undefined) return '';
  return ` (${n.minimum ?? 'no minimum'} to ${n.maximum ?? 'no maximum'})`;
}

/**
 * An argument the server leaves untyped (Home Assistant's mute flag) takes any
 * value; Gemini and ElevenLabs need a type, so it is declared as text, and the
 * server reads the text it is given ("true", "5") as the value.
 */
function untypedAsText(n: Node): Node {
  const base = n.description ?? '';
  const note = 'Give the value as plain text, for example true or 5.';
  return {
    ...n,
    type: 'string',
    description: base ? `${base}. ${note}`.replace(/\.\. /, '. ') : note,
  };
}

/** OpenAI Realtime takes JSON Schema; this is the part of it the reduced shape holds. */
function toOpenai(n: Node): Json {
  const out: Json = {};
  if (n.type) out['type'] = n.nullable ? [n.type, 'null'] : n.type;
  if (n.description) out['description'] = n.description;
  if (n.enum) out['enum'] = n.enum;
  if (n.minimum !== undefined) out['minimum'] = n.minimum;
  if (n.maximum !== undefined) out['maximum'] = n.maximum;
  if (n.properties) {
    out['properties'] = Object.fromEntries(
      Object.entries(n.properties).map(([k, v]) => [k, toOpenai(v)]),
    );
    if (n.required && n.required.length > 0) out['required'] = n.required;
  }
  if (n.items) out['items'] = toOpenai(n.items);
  return out;
}

/** Gemini's subset: upper-case types, `nullable`, only `date-time` as a format, no empty objects or item-less arrays. */
function toGemini(n: Node, where: string, isRoot = false): Json {
  if (!n.type) return toGemini(untypedAsText(n), where, isRoot);
  const out: Json = { type: n.type.toUpperCase() };
  if (n.nullable) out['nullable'] = true;
  if (n.description) out['description'] = n.description;
  if (n.enum) out['enum'] = n.enum;
  if (n.minimum !== undefined) out['minimum'] = n.minimum;
  if (n.maximum !== undefined) out['maximum'] = n.maximum;
  if (n.format === 'date-time') out['format'] = n.format;
  if (n.type === 'object') {
    if (n.properties && Object.keys(n.properties).length > 0) {
      out['properties'] = Object.fromEntries(
        Object.entries(n.properties).map(([k, v]) => [k, toGemini(v, `${where}.${k}`)]),
      );
      if (n.required && n.required.length > 0) out['required'] = n.required;
    } else if (!isRoot) {
      return unsupported(where, 'an object with no properties, which Gemini does not take');
    }
  }
  if (n.type === 'array') {
    if (!n.items) return unsupported(where, 'a list with no item type, which Gemini does not take');
    out['items'] = toGemini(n.items, `${where}[]`);
  }
  return out;
}

/**
 * ElevenLabs' client-tool parameters: every property, list items included, must
 * be described (a missing one is named by its parent), and only type, description,
 * string enums, properties and items are taken, so bounds go into the description.
 */
function toEleven(n: Node, where: string, label: string, isRoot = false): Json {
  if (!n.type) return toEleven(untypedAsText(n), where, label, isRoot);
  const out: Json = { type: n.type };
  if (!isRoot) out['description'] = `${n.description ?? label}${bounds(n)}`;
  if (n.enum) out['enum'] = n.enum;
  if (n.type === 'object') {
    if (n.properties && Object.keys(n.properties).length > 0) {
      out['properties'] = Object.fromEntries(
        Object.entries(n.properties).map(([k, v]) => [k, toEleven(v, `${where}.${k}`, words(k))]),
      );
      out['required'] = n.required ?? [];
    } else if (!isRoot) {
      return unsupported(where, 'an object with no properties, which ElevenLabs does not take');
    } else {
      out['properties'] = {};
      out['required'] = [];
    }
  }
  if (n.type === 'array') {
    if (!n.items)
      return unsupported(where, 'a list with no item type, which ElevenLabs does not take');
    out['items'] = toEleven(n.items, `${where}[]`, `an item of ${label}`);
  }
  return out;
}

/** The `parameters` of one tool in a provider's format, or `UnsupportedToolSchema`. */
export function providerSchema(provider: VoiceProvider, schema: ToolSchema): Json {
  const node = reduceRoot(schema);
  switch (provider) {
    // Plain JSON Schema, which OpenAI, Anthropic and Groq all take.
    case 'openai':
    case 'anthropic':
    case 'groq':
      return toOpenai(node);
    case 'gemini':
      return toGemini(node, 'arguments', true);
    case 'elevenlabs':
      return toEleven(node, 'arguments', 'arguments', true);
  }
}
