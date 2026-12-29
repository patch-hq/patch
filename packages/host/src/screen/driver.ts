// What a platform must do for Screen control (spec/02 § Screen control). One driver per host,
// chosen by platform: macOS (the signed `patch-screen` helper), Linux X11, Linux Wayland, or
// none. A driver reports what is actually available and fails loudly; it never pretends.

import type { ScreenBlocked, ScreenHolder, ScreenReach } from '@patch/wire';

export type { ScreenBlocked, ScreenHolder, ScreenReach };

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

/** What the computer shows while a chat has it (spec/02 § Screen control — On the computer). */
export interface ScreenBanner {
  driver: ScreenHolder;
  /** The chat's name. */
  title: string;
}

/** The banner button a person pressed. Using the mouse or keyboard is not one: taking over is explicit. */
export type PersonAction = 'take-over' | 'hand-back' | 'stop';

/** What input is for: a control, where the mouse presses, or whatever has the keyboard. */
export type ScreenAim = { ref: string } | { pointer: PointerRequest } | 'keyboard';

/** Where a request presses, lets go or scrolls. Moving the mouse does none of these. */
export const pressedAt = (req: PointerRequest): Array<{ x: number; y: number }> => {
  if (req.action === 'move') return [];
  const from = { x: req.x, y: req.y };
  return req.action === 'drag' && req.toX !== undefined && req.toY !== undefined
    ? [from, { x: req.toX, y: req.toY }]
    : [from];
};

/** Given to every input method; every synthetic event goes through it. */
export interface InputGuard {
  /** A person allowed this call on the Patch app. Without it, input that would reach it fails `ScreenPatchError`. */
  readonly patch: boolean;
  /** `step()`, then post one synthetic event. */
  input<T>(post: () => Promise<T>): Promise<T>;
  /** Throws once a person has taken over or the session has ended; for actions that post nothing. */
  step(): Promise<void>;
  /** Post an event that must happen whatever stopped the action (a button or key release). */
  release<T>(post: () => Promise<T>): Promise<T>;
}

export interface ScreenDriver {
  probe(): Promise<ScreenProbe>;
  open(target: { app?: string; path?: string; url?: string }): Promise<void>;
  look(opts: { app?: string; maxChars: number }): Promise<ScreenLook>;
  act(
    ref: string,
    action: ScreenAction,
    value: string | undefined,
    guard: Pick<InputGuard, 'patch'>,
  ): Promise<ScreenElement>;
  /** Whether input there would reach the Patch app, as far as the platform can tell. Changes nothing. */
  reachesPatch(aim: ScreenAim): Promise<boolean>;
  screenshot(maxSide: number): Promise<ScreenShot>;
  pointer(req: PointerRequest, guard: InputGuard): Promise<void>;
  keys(keys: string[], guard: InputGuard): Promise<void>;
  type(text: string, guard: InputGuard): Promise<void>;
  /**
   * When a person last used this computer's mouse or keyboard (ms epoch); the driver's own
   * synthetic events never count. Undefined when the platform cannot say.
   */
  personLastSeenAt(): Promise<number | undefined>;
  /**
   * Show who has the computer, on the computer, and start reporting the buttons pressed there to
   * `onPerson`; `null` clears both. Throws if it cannot be drawn. A change of `driver` to `agent`
   * (or a first show with it) resolves once the person has been still for 1 second, or after 5
   * seconds if they have not. A platform with no banner does the same without drawing, and has
   * nothing to report.
   */
  showSession(banner: ScreenBanner | null): Promise<void>;
  /** The one listener for `PersonAction`s, set once by the session's owner. */
  onPerson(listener: (action: PersonAction) => void): void;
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

/** Input was about to reach the Patch app, which nobody allowed this call. Nothing was sent there. */
export class ScreenPatchError extends Error {
  constructor() {
    super('the Patch app would have had this input');
    this.name = 'ScreenPatchError';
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
