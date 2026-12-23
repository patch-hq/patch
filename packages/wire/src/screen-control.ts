import { z } from 'zod';

// Screen control's shared vocabulary (spec/02 § Screen control), used by the host, server and surfaces.

export const SCREEN_MODES = ['enabled', 'ask-when-in-use', 'ask', 'disabled'] as const;
export const ScreenMode = z.enum(SCREEN_MODES);
export type ScreenMode = z.infer<typeof ScreenMode>;

export const ScreenReach = z.enum(['full', 'controls', 'none']);
export type ScreenReach = z.infer<typeof ScreenReach>;

/** A permission the operating system must grant by hand, named so the user knows which. */
export const ScreenBlocked = z
  .object({
    permission: z.enum([
      'accessibility',
      'screen-recording',
      'portal',
      'xtest',
      'atspi',
      'package',
    ]),
    /** Plain-language name, e.g. "Accessibility" or "xdotool (package)". */
    label: z.string().min(1),
    /** The host can open the system pane that grants it (macOS only). */
    canOpenSettings: z.boolean(),
  })
  .strict();
export type ScreenBlocked = z.infer<typeof ScreenBlocked>;

/**
 * What the person at the computer does to allow a permission the system will not prompt for:
 * the host opens the pane and shows its app in Finder, and they switch it on there.
 */
export function screenPermissionSteps(label: string): string {
  return `Turn on Patch Host in Privacy & Security → ${label}. If it isn’t listed, drag it in from the Finder window that opens.`;
}

export const ScreenHolder = z.enum(['agent', 'user']);
export type ScreenHolder = z.infer<typeof ScreenHolder>;

/** A computer's one screen session (spec/02 § Screen control — The session), on the chat that has it. */
export const ScreenSessionView = z
  .object({
    /** Who has control: the agent, or a person who took over. */
    driver: ScreenHolder,
    /** When the session began (ms epoch). */
    since: z.number().int().nonnegative(),
    /** The last action in plain words ("Clicking"); it stays between actions. */
    action: z.string().min(1).optional(),
    /** The system permission a call is waiting for someone at the computer to give. */
    waitingFor: ScreenBlocked.optional(),
  })
  .strict();
export type ScreenSessionView = z.infer<typeof ScreenSessionView>;

/** One host's screen control, as Settings → Computer use shows it. */
export const ScreenUseStatus = z
  .object({
    /** The host's operating system (`process.platform`), for the section label. */
    platform: z.string().min(1),
    mode: ScreenMode,
    reach: ScreenReach,
    /** Why reach is lower than full, in plain words ("No display attached"). */
    reason: z.string().min(1).optional(),
    blocked: ScreenBlocked.optional(),
    /** True while a chat has this computer's screen session. */
    active: z.boolean(),
    /** Who has control, while active. Absent from a host too old to say. */
    driver: ScreenHolder.optional(),
    actionLabel: z.string().min(1).optional(),
    since: z.number().int().nonnegative().optional(),
    chatId: z.string().min(1).optional(),
  })
  .strict();
export type ScreenUseStatus = z.infer<typeof ScreenUseStatus>;

/** A timeline entry, as far as the screen bar needs one. */
interface ToolEntry {
  kind: string;
  tool?: string | undefined;
  toolArgs?: unknown;
  callId?: string | undefined;
  startedAt?: number | undefined;
}

const SCREEN_TOOL_PREFIX = 'patch_screen_';
const bareTool = (tool: string): string => tool.replace(/^mcp__patch__/, '');

export function isScreenTool(tool: string | undefined): boolean {
  return tool !== undefined && bareTool(tool).startsWith(SCREEN_TOOL_PREFIX);
}

/** Plain words for a screen call, the same verbs Settings → Computer use shows. */
export function screenActionLabel(tool: string, args: unknown): string {
  const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
  switch (bareTool(tool).slice(SCREEN_TOOL_PREFIX.length)) {
    case 'open':
      return `Opening ${String(a['app'] ?? a['path'] ?? a['url'] ?? '')}`.trim();
    case 'look':
      return `Reading ${typeof a['app'] === 'string' ? a['app'] : 'the front app'}`;
    case 'act':
      return a['action'] === 'set_value' ? 'Filling in a field' : 'Pressing a control';
    case 'screenshot':
      return 'Looking at the screen';
    case 'mouse':
      return a['action'] === 'scroll'
        ? 'Scrolling'
        : a['action'] === 'drag'
          ? 'Dragging'
          : 'Clicking';
    case 'keys':
      return `Pressing ${Array.isArray(a['keys']) ? a['keys'].join(', ') : 'keys'}`;
    case 'type':
      return 'Typing';
    default:
      return 'Checking the screen';
  }
}

/** The chat's screen call still running (a tool_call with no result), if any; status checks do not count. */
export function runningScreenCall<E extends ToolEntry>(timeline: readonly E[]): E | undefined {
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind !== 'tool_call' || !isScreenTool(e.tool)) continue;
    if (bareTool(e.tool ?? '') === 'patch_screen_status') continue;
    const done = timeline.some((r) => r.kind === 'tool_result' && r.callId === e.callId);
    return done ? undefined : e;
  }
  return undefined;
}
