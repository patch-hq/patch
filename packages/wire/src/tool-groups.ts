// Patch's own tools, grouped for Settings → Tools (spec/07 § Voice tools).
//
// A user turns a whole group off for the voice and, separately, for every
// chat's agent on the host; not single built-in tools. `tools` are the voice's
// own names, the strings the host declares to every voice provider; the host
// drops a group's tools from a call when its Voice switch is off. `agentTools`
// are the same group's tools on Patch's MCP server (`patch_*`); the host adds
// them to every chat's disabled tools when its Agent switch is off. A group
// with no `agentTools` has no Agent switch: there is nothing for it to turn off.
// Tools in no group (look back, switch chat, end call, and the hand-off pair)
// are always on: a call cannot work without them, and hand-off has its own
// setting (Settings → Voice calls).

import type { McpServerConfig, McpServerTools, ToolGroup } from './events.js';
import { count } from './plural.js';

export interface ToolGroupInfo {
  id: ToolGroup;
  label: string;
  description: string;
  /** The voice's tool names. */
  tools: readonly string[];
  /** The group's tools on Patch's MCP server, by bare name (no `mcp__patch__`). */
  agentTools: readonly string[];
}

export const TOOL_GROUPS: readonly ToolGroupInfo[] = [
  {
    id: 'chats',
    label: 'Chats',
    description: "Find a chat, see how it's doing, send it a message, archive it",
    tools: ['find_chats', 'list_open_chats', 'chat_status', 'send_to_chat', 'archive_chat'],
    agentTools: [
      'patch_list_chats',
      'patch_list_open_chats',
      'patch_search_chats',
      'patch_peek',
      'patch_history',
      'patch_activity',
      'patch_host_log',
      'patch_send_to',
    ],
  },
  {
    id: 'timers',
    label: 'Timers',
    description: 'Set, change, cancel and list timers',
    tools: ['set_timer', 'update_timer', 'cancel_timer', 'list_timers'],
    agentTools: [
      'patch_set_timer',
      'patch_update_timer',
      'patch_cancel_timer',
      'patch_list_timers',
      'patch_wake_me',
      'patch_loop',
      'patch_cancel_wake',
      'patch_wake_status',
    ],
  },
  {
    id: 'screens',
    label: 'Screens',
    description:
      'See the screens, put a page on one, change it and take it off; leave a small card on idle screens',
    tools: [
      'list_screens',
      'show_on_screen',
      'update_screen',
      'remove_from_screen',
      'show_card',
      'list_cards',
      'dismiss_card',
    ],
    agentTools: [
      'patch_list_screens',
      'patch_show_on_screen',
      'patch_update_screen',
      'patch_remove_from_screen',
      'patch_show_card',
      'patch_list_cards',
      'patch_dismiss_card',
    ],
  },
  {
    id: 'tv',
    label: 'TV',
    description:
      'See what is on the TV, open an app, play and pause, put a note on it, and read or change its bedtime',
    tools: ['tv_status', 'tv_open', 'tv_control', 'tv_show', 'tv_limits'],
    agentTools: [
      'patch_tv_status',
      'patch_tv_open',
      'patch_tv_control',
      'patch_tv_show',
      'patch_tv_limits',
    ],
  },
];

/** The groups that belong to the Screens and TV experiment: offered only while `experimentalScreens` is on. */
export const SCREEN_TOOL_GROUPS: readonly ToolGroup[] = ['screens', 'tv'];

/** The groups in use: the switch-off list from Settings, plus Screens and TV while that experiment is off. */
export function groupsInUse(groupsOff: readonly ToolGroup[], screensOn: boolean): ToolGroup[] {
  return [...groupsOff, ...(screensOn ? [] : SCREEN_TOOL_GROUPS)];
}

/** The built-in groups Settings shows and the voice offers. */
export function offeredToolGroups(screensOn: boolean): ToolGroupInfo[] {
  return TOOL_GROUPS.filter((g) => screensOn || !SCREEN_TOOL_GROUPS.includes(g.id));
}

/** The group a built-in voice tool belongs to, or undefined for an always-on tool. */
export function toolGroupOf(tool: string): ToolGroup | undefined {
  return TOOL_GROUPS.find((g) => g.tools.includes(tool))?.id;
}

const PATCH_MCP_PREFIX = 'mcp__patch__';

/** The id the host gates a Patch MCP tool on (the same id a chat's own tool switch uses). */
export function patchToolId(tool: string): string {
  return `${PATCH_MCP_PREFIX}${tool}`;
}

/** The bare tool name: a tool arrives as `view_file` or `mcp__patch__view_file` depending on which side minted the event. */
export function toolLabel(name: string): string {
  return name.startsWith(PATCH_MCP_PREFIX) ? name.slice(PATCH_MCP_PREFIX.length) : name;
}

/** Every Patch MCP tool id a chat's agent loses when these groups' Agent switches are off. */
export function agentDisabledToolIds(groupsOff: readonly ToolGroup[]): string[] {
  return TOOL_GROUPS.filter((g) => groupsOff.includes(g.id)).flatMap((g) =>
    g.agentTools.map(patchToolId),
  );
}

/** The group whose Agent switch is off for this tool id, if any. */
export function agentToolGroupOf(toolId: string): ToolGroup | undefined {
  return TOOL_GROUPS.find((g) => g.agentTools.map(patchToolId).includes(toolId))?.id;
}

/** Patch's own voice tools that are in no group and so always on: hand-off, look back, end call, switch chat. */
export const VOICE_ALWAYS_ON_TOOLS = [
  'pass_to_agent',
  'check_status',
  'look_back',
  'switch_chat',
  'end_call',
] as const;

/**
 * What the account's hosts read from each MCP server (a host's reading of it
 * is the first that got its tools, else the first error), and every host that
 * could not run one: the only place Settings names a host for the tools.
 */
export function mcpToolsAcrossHosts(
  hosts: readonly { label: string; mcpTools?: Record<string, McpServerTools> | undefined }[],
): {
  read: Record<string, McpServerTools>;
  problems: { host: string; name: string; error: string }[];
} {
  const read: Record<string, McpServerTools> = {};
  const problems: { host: string; name: string; error: string }[] = [];
  for (const h of hosts) {
    for (const [name, tools] of Object.entries(h.mcpTools ?? {})) {
      if ('error' in tools) problems.push({ host: h.label, name, error: tools.error });
      const held = read[name];
      if (held === undefined || ('error' in held && 'tools' in tools)) read[name] = tools;
    }
  }
  return { read, problems };
}

/** What Settings says under an MCP server: how many tools it has and how many are off for the voice; empty when it could not be read. */
export function mcpServerSummary(
  server: Pick<McpServerConfig, 'voice' | 'voiceOff'>,
  read: McpServerTools | undefined,
): string {
  if (!server.voice) return 'Voice off';
  if (read === undefined) return 'Reading tools…';
  // A failure is said once, under Needs attention, not here.
  if ('error' in read) return '';
  const off = read.tools.filter((t) => server.voiceOff.includes(t.name)).length;
  const n = `${count(read.tools.length, 'tool')}`;
  return off === 0 ? n : `${n} · ${off} turned off for the voice`;
}

/** The server with one tool switched on or off for the voice; only the off names are kept. */
export function withVoiceToolSwitch<T extends Pick<McpServerConfig, 'voiceOff'>>(
  server: T,
  tool: string,
  on: boolean,
): T {
  const rest = server.voiceOff.filter((n) => n !== tool);
  return { ...server, voiceOff: on ? rest : [...rest, tool] };
}

/** How many tools the voice has, given what is on: Patch's own, then every MCP server's not turned off. */
export function voiceToolCount(
  servers: readonly McpServerConfig[],
  groupsOff: readonly ToolGroup[],
  read: Readonly<Record<string, McpServerTools>>,
): number {
  let n = VOICE_ALWAYS_ON_TOOLS.length;
  for (const g of TOOL_GROUPS) if (!groupsOff.includes(g.id)) n += g.tools.length;
  for (const s of servers) {
    const r = read[s.name];
    if (!s.voice || r === undefined || 'error' in r) continue;
    n += r.tools.filter((t) => !s.voiceOff.includes(t.name)).length;
  }
  return n;
}

/** The note under the tool list: the total, and that many tools cost speed and accuracy. */
export function voiceToolCountNote(count: number): string {
  return `The voice has ${count} tools. With many it can answer more slowly or pick the wrong one.`;
}
