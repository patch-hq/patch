// What a platform must do for Screen control (spec/02 § Screen control). One driver per host,
// chosen by platform: macOS (the signed `patch-screen` helper), Linux X11, Linux Wayland, or
// none. A driver reports what is actually available and fails loudly; it never pretends.

import type { ScreenBlocked, ScreenReach } from '@patch/wire';

export type { ScreenBlocked, ScreenReach };

export interface ScreenApp {
  name: string;
  pid: number;
  windows: number;
  front?: boolean;
}

export interface ScreenProbe {
  reach: ScreenReach;
  /** Why reach is below `full`, in plain words ("No display attached"). */
  reason?: string;
  blocked?: ScreenBlocked;
  apps: ScreenApp[];
}

/** One control in an app's accessibility tree. `ref` stays stable while the element exists. */
export interface ScreenElement {
  ref: string;
  role: string;
  name?: string;
  value?: string;
  enabled?: boolean;
  focused?: boolean;
  /** Nesting depth under the app, so a flat list still reads as a tree. */
  depth: number;
}

export interface ScreenLook {
  app: string;
  elements: ScreenElement[];
  truncated: boolean;
}

export type ScreenAction = 'press' | 'focus' | 'set_value' | 'show_menu' | 'raise';

/** A screenshot, already scaled to fit `maxSide`; `screenWidth`/`screenHeight` are the input coordinate space. */
export interface ScreenShot {
  png: Buffer;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
}

export type PointerAction = 'click' | 'double_click' | 'right_click' | 'move' | 'drag' | 'scroll';

/** In the screen's input coordinates (macOS points, X11 pixels). */
export interface PointerRequest {
  action: PointerAction;
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  scrollX?: number;
  scrollY?: number;
}

/**
 * Given to every input method; every synthetic event goes through it. A person's input is told
 * from ours by when each of ours finished posting: input reported later than that is theirs. The
 * platform reports only the latest input, but it is sampled before every post, so a person's
 * input cannot be hidden behind a later event of ours.
 */
export interface InputGuard {
  /** Throws if Stop was pressed or a person has used the computer; for actions that post nothing. */
  step(): Promise<void>;
  /** `step()`, then post one synthetic event and record when it finished. */
  input<T>(post: () => Promise<T>): Promise<T>;
  /** Post an event that must happen whatever stopped the action (a button or key release), and record it. */
  release<T>(post: () => Promise<T>): Promise<T>;
}

export interface ScreenDriver {
  probe(): Promise<ScreenProbe>;
  open(target: { app?: string; path?: string; url?: string }): Promise<void>;
  look(opts: { app?: string; maxChars: number }): Promise<ScreenLook>;
  act(ref: string, action: ScreenAction, value?: string): Promise<ScreenElement>;
  screenshot(maxSide: number): Promise<ScreenShot>;
  pointer(req: PointerRequest, guard: InputGuard): Promise<void>;
  keys(keys: string[], guard: InputGuard): Promise<void>;
  type(text: string, guard: InputGuard): Promise<void>;
  /**
   * When this computer's mouse or keyboard last produced input, synthetic events included
   * (ms epoch). Never later than the true time: a person's input must not be dated before it
   * happened, or it could be mistaken for ours. Undefined when the platform cannot say.
   */
  lastInputAt(): Promise<number | undefined>;
  /** Open the system pane that grants `permission`. Throws where there is none. */
  openPermissionSettings(permission: ScreenBlocked['permission']): Promise<void>;
  /**
   * Ask the operating system to show its own prompt for `permission` (macOS: "Patch Host would
   * like to control this computer"). Throws where the platform has no such prompt.
   */
  requestPermission(permission: ScreenBlocked['permission']): Promise<void>;
  /** Drop anything the driver remembers of the OS's answers, so the next probe asks it afresh. */
  forget(): void;
  close(): void;
}

/** A tool reached further than this host can (spec/06 § Screen tools — `screen_unavailable`). */
export class ScreenUnavailableError extends Error {
  readonly code = 'screen_unavailable' as const;
  constructor(message: string) {
    super(message);
    this.name = 'ScreenUnavailableError';
  }
}

/** The operating system has not granted something Patch cannot grant itself. */
export class ScreenBlockedError extends Error {
  readonly code = 'screen_blocked' as const;
  constructor(readonly blocked: ScreenBlocked) {
    super(
      blocked.permission === 'portal'
        ? 'Waiting for permission on the screen: someone at this computer has to accept the system prompt that lets Patch control it.'
        : blocked.permission === 'package'
          ? `${blocked.label} is not installed on this computer; install it to use screen control.`
          : blocked.canOpenSettings
            ? `${blocked.label} is not allowed for Patch on this computer. Someone at the computer has to turn Patch Host on in System Settings → Privacy & Security → ${blocked.label}; if it is not in the list, drag it in from the Finder window Patch opened, or add it with +. Settings → Computer use in Patch opens both again.`
            : `${blocked.label} is not allowed for Patch on this computer. Someone at the computer has to allow it.`,
    );
    this.name = 'ScreenBlockedError';
  }
}

export class ScreenRefNotFoundError extends Error {
  readonly code = 'ref_not_found' as const;
  constructor(ref: string) {
    super(`no control with ref ${ref} is on screen any more; call patch_screen_look again`);
    this.name = 'ScreenRefNotFoundError';
  }
}

/** A driver failure that is not one of the named ones; carries the platform's own words. */
export class ScreenDriverError extends Error {
  readonly code = 'screen_error' as const;
  constructor(message: string) {
    super(message);
    this.name = 'ScreenDriverError';
  }
}
