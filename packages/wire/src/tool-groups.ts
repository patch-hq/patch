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

import type {
  ClaudeMcpEntry,
  McpServerConfig,
  McpServerTools,
  McpToolInfo,
  ToolGroup,
} from './events.js';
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

/** What the account's hosts read from one MCP server: its tools from the first host that got them, and every host that could not. */
export interface McpServerReading {
  tools?: McpToolInfo[];
  /** A host's read was refused for want of a sign-in or token. */
  needsAuth?: true;
  failure?: { error: string; hosts: string[] };
}

/** Each server's reading across the account's hosts, by server name. */
export function mcpToolsAcrossHosts(
  hosts: readonly { label: string | null; mcpTools?: Record<string, McpServerTools> | undefined }[],
): Record<string, McpServerReading> {
  const out: Record<string, McpServerReading> = {};
  for (const h of hosts) {
    for (const [name, read] of Object.entries(h.mcpTools ?? {})) {
      const r = (out[name] ??= {});
      if ('tools' in read) r.tools ??= read.tools;
      else if ('needsAuth' in read) r.needsAuth = true;
      else if (r.failure) r.failure.hosts.push(...(h.label === null ? [] : [h.label]));
      else r.failure = { error: read.error, hosts: h.label === null ? [] : [h.label] };
    }
  }
  return out;
}

/** Why a server's tools could not be read, naming the hosts when another host read it; null when none failed. */
export function mcpServerProblem(reading: McpServerReading | undefined): string | null {
  const f = reading?.failure;
  if (!f) return null;
  return reading.tools && f.hosts.length > 0 ? `${f.error} (on ${f.hosts.join(', ')})` : f.error;
}

/** A remote server needs the person to sign in: a host was refused and Patch holds no credential for it. */
export function mcpNeedsSignIn(
  reading: McpServerReading | undefined,
  credentialed: boolean,
): boolean {
  return !credentialed && reading?.needsAuth === true && reading.tools === undefined;
}

/** What Settings says under one of Claude Code's servers: why it is unusable, else how many tools it has. */
export function claudeMcpState(
  entry: Pick<ClaudeMcpEntry, 'problem' | 'on'>,
  reading: McpServerReading | undefined,
  credentialed: boolean,
): { text: string; error: boolean } {
  if (entry.problem !== undefined) return { text: entry.problem, error: true };
  if (mcpNeedsSignIn(reading, credentialed)) return { text: 'Needs sign-in', error: false };
  const problem = mcpServerProblem(reading);
  if (problem !== null) return { text: problem, error: true };
  if (reading?.tools) return { text: count(reading.tools.length, 'tool'), error: false };
  return { text: entry.on ? 'Reading tools…' : 'Off', error: false };
}

/** Where one of Claude Code's servers lives, for its row: the user's, or a project's by folder name. */
export function claudeMcpScope(origin: ClaudeMcpEntry['origin']): string {
  if (origin.folder === undefined) return 'User';
  const parts = origin.folder.split(/[\\/]/).filter(Boolean);
  return `Project ${parts[parts.length - 1] ?? origin.folder}`;
}

/** What Settings says under an MCP server: how many tools it has and how many are off for the voice. */
export function mcpServerSummary(
  server: Pick<McpServerConfig, 'voice' | 'voiceOff'>,
  reading: McpServerReading | undefined,
): string {
  if (!server.voice) return 'Voice off';
  const tools = reading?.tools;
  if (tools === undefined) return reading?.failure ? '' : 'Reading tools…';
  const off = tools.filter((t) => server.voiceOff.includes(t.name)).length;
  const n = `${count(tools.length, 'tool')}`;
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
  readings: Readonly<Record<string, McpServerReading>>,
): number {
  let n = VOICE_ALWAYS_ON_TOOLS.length;
  for (const g of TOOL_GROUPS) if (!groupsOff.includes(g.id)) n += g.tools.length;
  for (const s of servers) {
    const tools = readings[s.name]?.tools;
    if (!s.voice || tools === undefined) continue;
    n += tools.filter((t) => !s.voiceOff.includes(t.name)).length;
  }
  return n;
}

/** Advice only: the voice has no limit on tools. */
const VOICE_TOOL_ADVICE = 20;

/** The note under the tool list: the total, and that many tools cost speed and accuracy. */
export function voiceToolCountNote(count: number): string {
  return `The voice has ${count} tools. With more than ${VOICE_TOOL_ADVICE} it can answer more slowly or pick the wrong one.`;
}
