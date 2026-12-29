import { z } from 'zod';

// Screen control's shared vocabulary (spec/02 § Screen control), used by the host, server and surfaces.

/** The tool a host names when it asks to use its computer's screen. */
export const SCREEN_CONTROL_TOOL = 'Screen control';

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

const SCREEN_TOOL = /^(mcp__patch__)?patch_screen_/;

export function isScreenTool(tool: string | undefined): boolean {
  return tool !== undefined && SCREEN_TOOL.test(tool);
}
