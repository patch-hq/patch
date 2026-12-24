import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { patchToolPromptId } from '@patch/wire';
import { strictArgsSchema } from '../toolArgs.js';
import type { PatchToolsServerOptions } from './assembly.js';

type AnyZod = z.ZodTypeAny & { _def: Record<string, unknown> };

/** A copy of a zod type with some of its definition replaced; every zod type is built from its definition. */
function cloneWith(schema: AnyZod, patch: Record<string, unknown>): AnyZod {
  const Ctor = schema.constructor as new (def: Record<string, unknown>) => AnyZod;
  return new Ctor({ ...schema._def, ...patch });
}

/**
 * The schema with the user's edits of parameter descriptions applied. A parameter's id is the
 * tool's id and the path to it (`tool.patch_x.a`, `tool.patch_x.items[].b`), the same paths the
 * catalogue is generated with. Where a wrapper (optional, default) and the type inside it both
 * carry a description, each layer at that path is edited.
 */
function redescribe(
  schema: AnyZod,
  path: string,
  edit: (path: string) => string | undefined,
): AnyZod {
  const def = schema._def;
  const innerKey = def['innerType'] !== undefined ? 'innerType' : 'schema';
  const inner = def[innerKey] as AnyZod | undefined;
  let out = schema;
  if (inner !== undefined) {
    out = cloneWith(schema, { [innerKey]: redescribe(inner, path, edit) });
  } else if (def['typeName'] === 'ZodArray') {
    out = cloneWith(schema, { type: redescribe(def['type'] as AnyZod, `${path}[]`, edit) });
  } else if (def['typeName'] === 'ZodObject') {
    const shape = (def['shape'] as () => Record<string, AnyZod>)();
    const next = Object.fromEntries(
      Object.entries(shape).map(([k, v]) => [
        k,
        redescribe(v, path === '' ? k : `${path}.${k}`, edit),
      ]),
    );
    out = cloneWith(schema, { shape: () => next });
  }
  const text = typeof def['description'] === 'string' ? edit(path) : undefined;
  return text === undefined ? out : out.describe(text);
}

function describeParams(
  tool: string,
  inputSchema: unknown,
  edits: Readonly<Record<string, string>>,
): unknown {
  const edit = (path: string): string | undefined => edits[patchToolPromptId(tool, path)];
  if (inputSchema instanceof z.ZodType) return redescribe(inputSchema as AnyZod, '', edit);
  return Object.fromEntries(
    Object.entries(inputSchema as Record<string, AnyZod>).map(([k, v]) => [
      k,
      redescribe(v, k, edit),
    ]),
  );
}

/** The one browser tool that is always listed; calling it enables the others. */
const BROWSER_ENTRY_TOOL = 'patch_browser_open';
/** The one screen tool that is always listed; calling it enables the others. */
const SCREEN_ENTRY_TOOL = 'patch_screen_status';

/** The toolsets listed only once their entry tool has been called. */
export type GatedToolset = 'browser' | 'screen';

const GATES: ReadonlyArray<{ set: GatedToolset; prefix: string; entry: string }> = [
  { set: 'browser', prefix: 'patch_browser_', entry: BROWSER_ENTRY_TOOL },
  { set: 'screen', prefix: 'patch_screen_', entry: SCREEN_ENTRY_TOOL },
];

/**
 * Wraps `server.registerTool` so every tool gets the user's description edit,
 * strict arguments and the omit and offer lists, whichever file registers it.
 *
 * The browser toolset is ~25 tools most sessions never touch, so only
 * `patch_browser_open` is listed up front. Calling it switches the rest on
 * (the server tells the client the tool list changed); until then they do
 * not exist for the session. The screen toolset works the same way from
 * `patch_screen_status`. Returns the switch for a toolset.
 */
export function wrapRegisterTool(
  server: McpServer,
  opts: Pick<PatchToolsServerOptions, 'toolPromptOverrides' | 'omitTools'> & {
    offerOnly?: readonly string[] | undefined;
  },
): (set: GatedToolset) => void {
  const gated: Record<GatedToolset, Array<{ enable: () => void }>> = { browser: [], screen: [] };
  const registerTool = server.registerTool.bind(server) as typeof server.registerTool;
  server.registerTool = ((name: string, ...rest: unknown[]) => {
    const config = rest[0] as { description?: string; inputSchema?: unknown };
    const edits = opts.toolPromptOverrides ?? {};
    const override = edits[patchToolPromptId(name)];
    if (override !== undefined) rest[0] = { ...config, description: override };
    let shape = config.inputSchema;
    if (shape !== undefined && shape !== null) {
      shape = describeParams(name, shape, edits);
      rest[0] = { ...(rest[0] as object), inputSchema: shape };
    }
    if (shape !== undefined && shape !== null && !(shape instanceof z.ZodType)) {
      rest[0] = {
        ...(rest[0] as object),
        inputSchema: strictArgsSchema(name, shape as z.ZodRawShape),
      };
    }
    const tool = (
      registerTool as (n: string, ...r: unknown[]) => { enable: () => void; disable: () => void }
    )(name, ...rest);
    if (opts.omitTools?.includes(name) || (opts.offerOnly && !opts.offerOnly.includes(name))) {
      (tool as unknown as { remove: () => void }).remove();
      return tool;
    }
    const gate = GATES.find((g) => name.startsWith(g.prefix) && name !== g.entry);
    if (gate !== undefined) {
      tool.disable();
      gated[gate.set].push(tool);
    }
    return tool;
  }) as typeof server.registerTool;
  const enabled = new Set<GatedToolset>();
  return (set) => {
    if (enabled.has(set)) return;
    enabled.add(set);
    for (const t of gated[set]) t.enable();
  };
}
