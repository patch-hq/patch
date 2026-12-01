// spec/14 ## Main chat panel — Tool calls: every tool call is one box whose
// second line says where the call came from ("Home Assistant", "Todoist",
// "Timers", "Chats"). Web and mobile both draw that line, so it is derived
// here, once, from the tool's name alone.

import { toolGroupOf, TOOL_GROUPS } from './tool-groups.js';

/** A built-in agent tool's source. */
const BUILT_IN_SOURCE: Record<string, string> = {
  Read: 'Files',
  Write: 'Files',
  Edit: 'Files',
  MultiEdit: 'Files',
  NotebookEdit: 'Files',
  Glob: 'Files',
  Grep: 'Files',
  Bash: 'Terminal',
  Monitor: 'Terminal',
  WebFetch: 'Web',
  WebSearch: 'Web',
  Task: 'Agents',
  Agent: 'Agents',
  Skill: 'Skills',
  TodoWrite: 'Plan',
  ToolSearch: 'Tools',
};

/** Patch's own `mcp__patch__<tool>` tools, by what they act on. */
const PATCH_TOOL_SOURCE: [RegExp, string][] = [
  [/^patch_(send_to|history|peek|list_chats|search_chats|chat)/, 'Chats'],
  [/^patch_(agent|delegate)$/, 'Agents'],
  [/^patch_job/, 'Jobs'],
  [/^patch_(notify|ask_human)/, 'Notifications'],
  [/^(view_file|link_file)$/, 'Files'],
  [/^patch_pad/, 'Pads'],
  [/^patch_(wake|cancel_wake|loop|watch)/, 'Watches'],
  [/^patch_goal/, 'Goals'],
  [/^patch_browser/, 'Browser'],
];

/** Servers whose id does not read well as words. */
const SERVER_NAME: Record<string, string> = {
  homeassistant: 'Home Assistant',
};

/** `home_assistant` / `home-assistant` as "Home Assistant". */
function titleCase(id: string): string {
  const named = SERVER_NAME[id.toLowerCase()];
  if (named !== undefined) return named;
  return id
    .split(/[_-]+/)
    .filter((w) => w !== '')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Where a tool call came from, as the word under its sentence. An MCP tool is
 * its server; Patch's own tools are the thing they act on; a voice tool is its
 * Settings group.
 */
/**
 * The server name Patch's own voice tools are recorded under in a chat
 * (`mcp__voice__send_to_chat`). It is not an MCP server: nothing can be asked
 * about it, so a surface draws no MCP App for these calls.
 */
export const VOICE_TOOL_SERVER = 'voice';

/** Is this one of the voice agent's own tools, as recorded in a chat? */
export function isVoiceTool(tool: string | undefined): boolean {
  return tool !== undefined && tool.startsWith(`mcp__${VOICE_TOOL_SERVER}__`);
}

export function toolSource(tool: string | undefined): string {
  if (tool === undefined) return 'Tools';
  const builtIn = BUILT_IN_SOURCE[tool];
  if (builtIn !== undefined) return builtIn;
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) {
    const [, server, name] = mcp as unknown as [string, string, string];
    if (server !== 'patch') return titleCase(server);
    return PATCH_TOOL_SOURCE.find(([re]) => re.test(name))?.[1] ?? 'Patch';
  }
  const bare = PATCH_TOOL_SOURCE.find(([re]) => re.test(tool))?.[1];
  if (bare !== undefined) return bare;
  const group = toolGroupOf(tool);
  if (group !== undefined) return TOOL_GROUPS.find((g) => g.id === group)?.label ?? 'Patch';
  return 'Tools';
}
