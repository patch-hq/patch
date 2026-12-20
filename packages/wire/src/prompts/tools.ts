// Patch's tools (BUILD-PLAN § 1, "Tools"): each tool's description and each parameter's description
// is an entry, so the Prompts page can show and edit it. The text is read off the tools themselves
// into `tools.generated.ts`; a host test fails when the file drifts from the code.

import { GENERATED_TOOL_PROMPTS } from './tools.generated.js';
import { sentToAll } from './sent.js';
import type { PromptEntry } from './types.js';

export interface GeneratedTool {
  name: string;
  description: string;
  params: ReadonlyArray<{ path: string; description: string }>;
}

export interface GeneratedToolPrompts {
  /** What the Patch tools server says about itself when a client connects. */
  serverInstructions: string;
  /** The tools Patch's MCP server lists, by name. */
  patch: readonly GeneratedPatchTool[];
  /** The tools the voice agent is given, by name. */
  voice: readonly GeneratedTool[];
}

export interface GeneratedPatchTool extends GeneratedTool {
  /** One sentence for the Tools panel, written beside the tool's description. */
  blurb: string;
  /** The parameters as a compact signature, `prompt: string, title?: string`. */
  signature: string;
}

/** The id of a Patch tool's description, or of one of its parameters. */
export const patchToolPromptId = (name: string, param?: string): string =>
  param === undefined ? `tool.${name}` : `tool.${name}.${param}`;

/** The id of a voice tool's description, or of one of its parameters. */
export const voiceToolPromptId = (name: string, param?: string): string =>
  param === undefined ? `voice.tool.${name}` : `voice.tool.${name}.${param}`;

const toolEntries = (
  tools: readonly GeneratedTool[],
  idOf: (name: string, param?: string) => string,
  group: 'Patch tools' | 'Voice',
  readBy: string,
): PromptEntry[] =>
  tools.flatMap((tool) => [
    {
      id: idOf(tool.name),
      group,
      title: tool.name,
      readBy,
      default: tool.description,
      slots: [],
      sentTo: sentToAll(),
      owner: 'patch' as const,
    },
    ...tool.params.map((p) => ({
      id: idOf(tool.name, p.path),
      group,
      title: `${tool.name} · ${p.path === '' ? 'arguments' : p.path}`,
      readBy,
      default: p.description,
      slots: [],
      sentTo: sentToAll(),
      owner: 'patch' as const,
    })),
  ]);

export const TOOL_ENTRIES: readonly PromptEntry[] = [
  {
    id: 'tools.server-instructions',
    group: 'Patch tools',
    title: 'Patch tools: what the server says about itself',
    readBy: "Read by the agent when it connects to Patch's tools",
    default: GENERATED_TOOL_PROMPTS.serverInstructions,
    slots: [],
    sentTo: sentToAll(),
    owner: 'patch',
  },
  ...toolEntries(
    GENERATED_TOOL_PROMPTS.patch,
    patchToolPromptId,
    'Patch tools',
    "Read by the agent in Patch's tool list",
  ),
  ...toolEntries(
    GENERATED_TOOL_PROMPTS.voice,
    voiceToolPromptId,
    'Voice',
    'Read by the voice agent in its tool list',
  ),
];
