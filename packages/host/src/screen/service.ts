// Screen control (spec/02 § Screen control): the host's mode, the gate every tool call goes
// through, whether a person is using the computer, and what Settings → Computer use shows.

import type { ScreenMode, ScreenUseStatus } from '@patch/wire';
import type { Logger } from 'pino';
import type { PermissionResult } from '../chat/permissions.js';
import {
  ScreenBlockedError,
  ScreenUnavailableError,
  type InputGuard,
  type PointerRequest,
  type ScreenAction,
  type ScreenBlocked,
  type ScreenDriver,
  type ScreenElement,
  type ScreenLook,
  type ScreenProbe,
} from './driver.js';

/** The permission card's tool label; surfaces key "Always allow on <host>" off it. */
export const SCREEN_CONTROL_TOOL = 'Screen control';

/** Untouched this long, the computer counts as not in use (spec: 2 minutes, fixed). */
export const IDLE_FOR_MS = 2 * 60_000;
/**
 * Clock slack when telling our input from a person's: input reported more than this after one of
 * our events finished posting is theirs. Drivers report input times that are never late, so this
 * only covers rounding.
 */
const OWN_EVENT_SLACK_MS = 5;
/** How long a probe answer is reused. */
const PROBE_TTL_MS = 3_000;
/** How often the person's input is sampled while it matters (Ask when in use). */
const WATCH_INPUT_MS = 5_000;
/** How long a tool call waits for someone at the computer to grant a system permission. */
export const PERMISSION_WAIT_MS = 10 * 60_000;
/** How often the system is asked again while waiting for that grant. */
const PERMISSION_POLL_MS = 2_000;
/** Screenshots are scaled so their longer side is at most this. */
export const SCREENSHOT_MAX_SIDE = 1600;

export class ScreenDisabledError extends Error {
  readonly code = 'screen_disabled' as const;
  constructor() {
    super(
      'Screen control is Disabled on this computer. The user can change it in Settings → Computer use; do not try to get round it.',
    );
    this.name = 'ScreenDisabledError';
  }
}

export class ScreenDeniedError extends Error {
  readonly code = 'screen_denied' as const;
  constructor(message?: string) {
    super(
      message ??
        'The user denied screen control for this chat. Do not retry; ask them first if you still need it.',
    );
    this.name = 'ScreenDeniedError';
  }
}

export class ScreenStoppedError extends Error {
  readonly code = 'screen_stopped' as const;
  constructor() {
    super(
      'The user pressed Stop: this screen action was cancelled. Do not retry or carry on using the screen unless the user asks you to.',
    );
    this.name = 'ScreenStoppedError';
  }
}

export class ScreenUserDrivingError extends Error {
  readonly code = 'user_was_driving' as const;
  constructor() {
    super(
      "A person used this computer's mouse or keyboard while you were acting, so your action stopped part-way. Look again before acting: they may have changed what is on screen.",
    );
    this.name = 'ScreenUserDrivingError';
  }
}

export interface ScreenServiceDeps {
  driver: ScreenDriver;
  logger: Logger;
  /** This host's name, as the permission card says it. */
  hostName: () => string;
  mode: () => ScreenMode;
  setMode: (mode: ScreenMode) => void;
  /** The account's Computer use switch. Off, every screen action asks; approving is what turns it on. */
  experimental: () => boolean;
  /** Raise a permission card on the chat (the same path every tool approval takes). */
  askPermission: (chatId: string, tool: string, description: string) => Promise<PermissionResult>;
  now?: () => number;
  /** Tests shorten the wait for a system permission. */
  permissionWaitMs?: number;
  permissionPollMs?: number;
}

interface Shot {
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
}

interface Running {
  chatId: string;
  label: string;
  since: number;
  stopped: boolean;
}

export class ScreenService {
  private readonly allowedChats = new Set<string>();
  private readonly lastShot = new Map<string, Shot>();
  private probeCache: { at: number; value: Promise<ScreenProbe> } | undefined;
  /** Every action in progress, across chats. */
  private readonly running = new Set<Running>();
  /** Bumped by Stop: an approval that was waiting when Stop was pressed does not go on to act. */
  private stopEpoch = 0;
  /** When our last synthetic event finished posting. */
  private lastSyntheticAt = 0;
  /** The last moment input that was not ours was seen; undefined until seen. */
  private lastHumanAt: number | undefined;
  /** False when the platform cannot say when input last happened. */
  private inputKnown = true;
  private watcher: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: ScreenServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.syncWatcher();
  }

  mode(): ScreenMode {
    return this.deps.mode();
  }

  setMode(mode: ScreenMode): void {
    this.deps.setMode(mode);
    // A host turned down takes back what it gave: the next call asks again.
    if (mode !== 'enabled') this.allowedChats.clear();
    // Disabled means now: whatever is running stops.
    if (mode === 'disabled') this.stop();
    this.syncWatcher();
    this.deps.logger.info({ mode }, 'screen control mode changed');
  }

  /** Sample the person's input only while a decision depends on it. */
  private syncWatcher(): void {
    const want = this.deps.mode() === 'ask-when-in-use';
    if (want && !this.watcher) {
      this.watcher = setInterval(
        () =>
          void this.observeInput().catch((err: unknown) =>
            this.deps.logger.warn(
              { err: err instanceof Error ? err.message : String(err) },
              'could not read when this computer was last used',
            ),
          ),
        WATCH_INPUT_MS,
      );
      this.watcher.unref();
    } else if (!want && this.watcher) {
      clearInterval(this.watcher);
      this.watcher = undefined;
    }
  }

  /** Update what we know of the person's last input; returns that input time when it is a person's. */
  private async observeInput(): Promise<number | undefined> {
    const t = await this.deps.driver.lastInputAt();
    if (t === undefined) {
      this.inputKnown = false;
      return undefined;
    }
    this.inputKnown = true;
    if (t > this.lastSyntheticAt + OWN_EVENT_SLACK_MS) {
      this.lastHumanAt = Math.max(this.lastHumanAt ?? 0, t);
      return t;
    }
    return undefined;
  }

  /** Someone has used this computer within the last 2 minutes, or the platform cannot tell. */
  async inUse(): Promise<boolean> {
    await this.observeInput();
    if (!this.inputKnown) return true;
    return this.lastHumanAt !== undefined && this.now() - this.lastHumanAt < IDLE_FOR_MS;
  }

  probe(): Promise<ScreenProbe> {
    const at = this.now();
    if (this.probeCache && at - this.probeCache.at < PROBE_TTL_MS) return this.probeCache.value;
    const value = this.deps.driver.probe();
    this.probeCache = { at, value };
    value.catch(() => {
      if (this.probeCache?.value === value) this.probeCache = undefined;
    });
    return value;
  }

  async status(): Promise<ScreenUseStatus> {
    const p = await this.probe();
    // The newest action is the one shown.
    const r = [...this.running].at(-1);
    return {
      platform: process.platform,
      mode: this.mode(),
      reach: p.reach,
      ...(p.reason ? { reason: p.reason } : {}),
      ...(p.blocked ? { blocked: p.blocked } : {}),
      active: this.running.size > 0,
      ...(r ? { actionLabel: r.label, since: r.since, chatId: r.chatId } : {}),
    };
  }

  /**
   * Stop (Settings → Computer use, the chat bar, the phone): every running action fails with
   * `screen_stopped`, and an approval still waiting on its card does not go on to act.
   */
  stop(): boolean {
    this.stopEpoch += 1;
    for (const run of this.running) run.stopped = true;
    return this.running.size > 0;
  }

  async openPermissionSettings(): Promise<void> {
    const p = await this.probe();
    if (!p.blocked) throw new Error('nothing is blocking screen control on this computer');
    if (!p.blocked.canOpenSettings) {
      throw new Error(`${p.blocked.label} has no settings pane Patch can open on this computer`);
    }
    await this.deps.driver.openPermissionSettings(p.blocked.permission);
    this.probeCache = undefined;
  }

  /** The gate every acting tool passes (spec/02 § Screen control — Mode). */
  private async gate(chatId: string): Promise<void> {
    const epoch = this.stopEpoch;
    const mode = this.mode();
    if (mode === 'disabled') throw new ScreenDisabledError();
    // With Computer use off for the account, nothing is allowed without asking: the card's
    // Approve is what turns it on.
    const on = this.deps.experimental();
    if (this.allowedChats.has(chatId) || (on && mode === 'enabled')) return;
    const busy = mode === 'ask-when-in-use' ? await this.inUse() : false;
    if (on && mode === 'ask-when-in-use' && !busy) return;
    const host = this.deps.hostName();
    const result = await this.deps.askPermission(
      chatId,
      SCREEN_CONTROL_TOOL,
      `Use the apps, screen, mouse and keyboard on ${host}.${busy ? ' Someone is using it right now.' : ''}`,
    );
    if (!result.approve) throw new ScreenDeniedError(result.denyMessage);
    if (this.stopEpoch !== epoch) throw new ScreenStoppedError();
    if (this.mode() === 'disabled') throw new ScreenDisabledError();
    this.allowedChats.add(chatId);
    if (result.sessionAllow === true) this.setMode('enabled');
  }

  /**
   * What a tool needs of the computer; fails with the reason when it is not there. A system
   * permission someone at the computer can grant is asked for with the system's own prompt, and
   * the call waits for it (up to PERMISSION_WAIT_MS), so the agent carries on once it is given.
   */
  private async need(chatId: string, level: 'controls' | 'full'): Promise<ScreenProbe> {
    const epoch = this.stopEpoch;
    const until = this.now() + (this.deps.permissionWaitMs ?? PERMISSION_WAIT_MS);
    let asked: ScreenBlocked['permission'] | undefined;
    let waiting: Running | undefined;
    try {
      for (;;) {
        const p = await this.probe();
        // The Wayland portal asks the person when input or a screenshot first needs it: let it.
        if (p.reach === 'controls' && p.blocked?.permission === 'portal') return p;
        const short = p.reach === 'none' || (level === 'full' && p.reach !== 'full');
        if (!short || !p.blocked?.canOpenSettings) return this.reachOrThrow(p, level);
        if (this.stopEpoch !== epoch) throw new ScreenStoppedError();
        if (this.now() >= until) throw new ScreenBlockedError(p.blocked);
        if (asked !== p.blocked.permission) {
          asked = p.blocked.permission;
          if (waiting) this.running.delete(waiting);
          waiting = {
            chatId,
            label: `Waiting for ${p.blocked.label}`,
            since: this.now(),
            stopped: false,
          };
          this.running.add(waiting);
          await this.deps.driver.requestPermission(asked);
          this.deps.logger.info({ permission: asked }, 'asked the system for a screen permission');
        }
        await new Promise((r) => setTimeout(r, this.deps.permissionPollMs ?? PERMISSION_POLL_MS));
        // A Screen Recording grant reaches only a freshly started helper; restart it when
        // nothing else is using it.
        if (asked === 'screen-recording' && this.running.size === 1) this.deps.driver.forget();
        this.probeCache = undefined;
      }
    } finally {
      if (waiting) this.running.delete(waiting);
    }
  }

  private reachOrThrow(p: ScreenProbe, level: 'controls' | 'full'): ScreenProbe {
    if (p.reach === 'none' || (level === 'full' && p.reach !== 'full')) {
      if (p.blocked) throw new ScreenBlockedError(p.blocked);
      throw new ScreenUnavailableError(
        level === 'full' && p.reach === 'controls'
          ? `This needs a display, and there is none to capture: ${p.reason ?? 'no display'}. Use patch_screen_look and patch_screen_act instead — they work without one.`
          : `There is no desktop session on this computer${p.reason ? ` (${p.reason})` : ''}, so there is nothing to look at or control.`,
      );
    }
    return p;
  }

  /** Run one action: gated, shown as running, stoppable, and stopped by a person's input. */
  private async act<T>(
    chatId: string,
    label: string,
    level: 'controls' | 'full',
    work: (guard: InputGuard) => Promise<T>,
  ): Promise<T> {
    await this.gate(chatId);
    await this.need(chatId, level);
    const since = this.now();
    const run: Running = { chatId, label, since, stopped: false };
    this.running.add(run);
    const posted = async <T>(post: () => Promise<T>): Promise<T> => {
      try {
        return await post();
      } finally {
        // Recorded when the event has finished posting, so its own input time is never later.
        this.lastSyntheticAt = this.now();
      }
    };
    const guard: InputGuard = {
      step: async () => {
        if (run.stopped) throw new ScreenStoppedError();
        const human = await this.observeInput();
        if (human !== undefined && human > since) throw new ScreenUserDrivingError();
      },
      input: async (post) => {
        await guard.step();
        return posted(post);
      },
      release: (post) => posted(post),
    };
    try {
      const out = await work(guard);
      if (run.stopped) throw new ScreenStoppedError();
      return out;
    } catch (err) {
      // A person took over: this chat's approval is spent, and the next call goes through the
      // mode again (under Ask when in use, it now asks).
      if (err instanceof ScreenUserDrivingError) this.allowedChats.delete(chatId);
      throw err;
    } finally {
      this.running.delete(run);
      this.probeCache = undefined;
    }
  }

  // ---- The tools (spec/06 § Screen tools) ---------------------------------------------------

  async statusFor(): Promise<Record<string, unknown>> {
    // Disabled shares nothing about what is on the computer.
    if (this.mode() === 'disabled') return { mode: 'disabled' };
    // Nor does an account that has not turned Computer use on: the first action asks.
    if (!this.deps.experimental()) {
      return {
        computerUse: 'off',
        note: 'Computer use is off for this account. Your first patch_screen_* action asks the user; approving turns it on.',
      };
    }
    const [s, p] = await Promise.all([this.status(), this.probe()]);
    const front = p.apps.find((a) => a.front);
    return {
      reach: s.reach,
      ...(s.reason ? { reason: s.reason } : {}),
      ...(s.blocked ? { blocked: s.blocked } : {}),
      mode: s.mode,
      ...(front ? { frontApp: front.name } : {}),
      apps: p.apps,
    };
  }

  async open(chatId: string, target: { app?: string; path?: string; url?: string }) {
    const given = [target.app, target.path, target.url].filter((v) => v !== undefined);
    if (given.length !== 1) throw new Error('give exactly one of app, path or url');
    const what = target.app ?? target.path ?? target.url ?? '';
    return this.act(chatId, `Opening ${what}`, 'controls', async () => {
      await this.deps.driver.open(target);
      this.probeCache = undefined;
      const p = await this.deps.driver.probe();
      const front = p.apps.find((a) => a.front);
      return front ? { frontApp: front.name } : {};
    });
  }

  look(chatId: string, opts: { app?: string; maxChars?: number }): Promise<ScreenLook> {
    return this.act(chatId, `Reading ${opts.app ?? 'the front app'}`, 'controls', () =>
      this.deps.driver.look({
        ...(opts.app !== undefined ? { app: opts.app } : {}),
        maxChars: opts.maxChars ?? 50_000,
      }),
    );
  }

  actOn(
    chatId: string,
    ref: string,
    action: ScreenAction,
    value?: string,
  ): Promise<{ element: ScreenElement }> {
    const verb = {
      press: 'Pressing',
      focus: 'Focusing',
      set_value: 'Setting',
      show_menu: 'Opening the menu of',
      raise: 'Raising',
    }[action];
    return this.act(chatId, `${verb} a control`, 'controls', async (guard) => {
      await guard.step();
      return { element: await this.deps.driver.act(ref, action, value) };
    });
  }

  async screenshot(chatId: string) {
    return this.act(chatId, 'Looking at the screen', 'full', () => this.capture(chatId));
  }

  private async capture(chatId: string) {
    const s = await this.deps.driver.screenshot(SCREENSHOT_MAX_SIDE);
    this.lastShot.set(chatId, {
      scaleX: s.width / s.screenWidth,
      scaleY: s.height / s.screenHeight,
      width: s.width,
      height: s.height,
    });
    return {
      data: s.png.toString('base64'),
      mimeType: 'image/png',
      width: s.width,
      height: s.height,
    };
  }

  async mouse(chatId: string, req: PointerRequest) {
    const label = {
      click: 'Clicking',
      double_click: 'Double-clicking',
      right_click: 'Right-clicking',
      move: 'Moving the mouse',
      drag: 'Dragging',
      scroll: 'Scrolling',
    }[req.action];
    return this.act(chatId, label, 'full', async (guard) => {
      const shot = this.lastShot.get(chatId);
      if (!shot)
        throw new Error(
          'take a screenshot with patch_screen_screenshot first: coordinates are in the last screenshot',
        );
      const inside = (x: number, y: number) =>
        x >= 0 && y >= 0 && x < shot.width && y < shot.height;
      if (
        !inside(req.x, req.y) ||
        (req.toX !== undefined && req.toY !== undefined && !inside(req.toX, req.toY))
      ) {
        throw new Error(
          `coordinates must be inside the last screenshot (${shot.width}×${shot.height})`,
        );
      }
      const toScreen = (x: number, y: number) => ({ x: x / shot.scaleX, y: y / shot.scaleY });
      const at = toScreen(req.x, req.y);
      const to =
        req.toX !== undefined && req.toY !== undefined ? toScreen(req.toX, req.toY) : undefined;
      await this.deps.driver.pointer(
        {
          action: req.action,
          x: at.x,
          y: at.y,
          ...(to ? { toX: to.x, toY: to.y } : {}),
          ...(req.scrollX !== undefined ? { scrollX: req.scrollX } : {}),
          ...(req.scrollY !== undefined ? { scrollY: req.scrollY } : {}),
        },
        guard,
      );
      return this.capture(chatId);
    });
  }

  keys(chatId: string, keys: string[]) {
    return this.act(chatId, `Pressing ${keys.join(', ')}`, 'controls', async (guard) => {
      await this.deps.driver.keys(keys, guard);
      return {};
    });
  }

  type(chatId: string, text: string) {
    return this.act(chatId, 'Typing', 'controls', async (guard) => {
      await this.deps.driver.type(text, guard);
      return {};
    });
  }

  close(): void {
    if (this.watcher) clearInterval(this.watcher);
    this.deps.driver.close();
  }
}
