// Screen control (spec/02 § Screen control): what the tools ask of the computer and what Settings →
// Computer use shows. The mode and permission card are the gate's; whether the computer is free,
// and who is driving it, is the session's; what the system allows is the reach's. This ties them to
// the driver, one tool call at a time.

import type { ScreenMode, ScreenUseStatus } from '@patch/wire';
import type { Logger } from 'pino';
import type { PermissionResult } from '../chat/permissions.js';
import type {
  InputGuard,
  PointerRequest,
  ScreenAction,
  ScreenAim,
  ScreenDriver,
  ScreenElement,
  ScreenLook,
  ScreenProbe,
} from './driver.js';
import { ScreenDisabledError } from './errors.js';
import { ScreenGate } from './gate.js';
import { isPatchHotkey } from './hotkeys.js';
import { ScreenReach } from './reach.js';
import {
  realClock,
  ScreenSession,
  type CallKind,
  type Clock,
  type StoppedChats,
} from './session.js';

export { SCREEN_CONTROL_TOOL } from '@patch/wire';
export { IDLE_FOR_MS } from './gate.js';
export { PERMISSION_WAIT_MS } from './reach.js';

/** Screenshots are scaled so their longer side is at most this. */
export const SCREENSHOT_MAX_SIDE = 1600;

/** A person allowed one call and no other: `patch`, knowing it is on the Patch app. */
export type Leave = 'once' | 'patch';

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
  /** The chat's name, as the banner and `screen_busy` say it. */
  chatName: (chatId: string) => string;
  /** The chat's screen session changed: say so on its `chat.state`. */
  sessionChanged: (chatId: string) => void;
  /** The chats Stop keeps off the screen. */
  stopped: StoppedChats;
  /** Throws while a card waits that the call's input could answer in the person's place. */
  mayInput: (kind: CallKind) => void;
  clock?: Clock;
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

export class ScreenService {
  readonly session: ScreenSession;
  private readonly gate: ScreenGate;
  private readonly reach: ScreenReach;
  private readonly lastShot = new Map<string, Shot>();
  /** What was last read, to name the controls in it. */
  private lastLook: (ScreenLook & { chatId: string }) | undefined;

  constructor(private readonly deps: ScreenServiceDeps) {
    const clock = deps.clock ?? realClock;
    this.gate = new ScreenGate({
      mode: deps.mode,
      setMode: (mode) => this.setMode(mode),
      experimental: deps.experimental,
      hostName: deps.hostName,
      askPermission: deps.askPermission,
      personLastSeenAt: () => deps.driver.personLastSeenAt(),
      now: clock.now,
    });
    this.reach = new ScreenReach({
      driver: deps.driver,
      logger: deps.logger,
      now: clock.now,
      ...(deps.permissionWaitMs !== undefined ? { permissionWaitMs: deps.permissionWaitMs } : {}),
      ...(deps.permissionPollMs !== undefined ? { permissionPollMs: deps.permissionPollMs } : {}),
    });
    this.session = new ScreenSession({
      driver: deps.driver,
      logger: deps.logger,
      clock,
      chatName: deps.chatName,
      changed: (chatId) => {
        // Coordinates from a session that has ended are out of date.
        if (!this.session.viewOf(chatId)) this.lastShot.delete(chatId);
        deps.sessionChanged(chatId);
      },
      tookOver: (chatId) => this.gate.revoke(chatId),
      stopped: deps.stopped,
      mayInput: deps.mayInput,
    });
  }

  mode(): ScreenMode {
    return this.deps.mode();
  }

  setMode(mode: ScreenMode): void {
    this.deps.setMode(mode);
    // A host turned down takes back what it gave: the next call asks again.
    if (mode !== 'enabled') this.gate.revokeAll();
    // Disabled means now: the session ends and every waiting call fails.
    if (mode === 'disabled') this.session.disable();
    this.deps.logger.info({ mode }, 'screen control mode changed');
  }

  probe(): Promise<ScreenProbe> {
    return this.reach.probe();
  }

  async status(): Promise<ScreenUseStatus> {
    const p = await this.probe();
    const open = this.session.active();
    return {
      platform: process.platform,
      mode: this.mode(),
      reach: p.reach,
      ...(p.reason ? { reason: p.reason } : {}),
      ...(p.blocked ? { blocked: p.blocked } : {}),
      active: open !== undefined,
      ...(open
        ? {
            driver: open.view.driver,
            since: open.view.since,
            chatId: open.chatId,
            ...(open.view.action !== undefined ? { actionLabel: open.view.action } : {}),
          }
        : {}),
    };
  }

  /** Stop in Settings → Computer use: whichever chat has the screen loses it. */
  stop(): boolean {
    return this.session.stopCurrent();
  }

  async openPermissionSettings(): Promise<void> {
    const p = await this.probe();
    if (!p.blocked) throw new Error('nothing is blocking screen control on this computer');
    if (!p.blocked.canOpenSettings) {
      throw new Error(`${p.blocked.label} has no settings pane Patch can open on this computer`);
    }
    await this.deps.driver.openPermissionSettings(p.blocked.permission);
    this.reach.invalidate();
  }

  /**
   * One gated call: through the mode, into the session, past any system permission, then `work`.
   * `reads` calls (look, screenshot) may go first after a person hands back; the rest may not.
   */
  private async act<T>(
    chatId: string,
    label: string,
    level: 'controls' | 'full',
    reads: boolean,
    leave: Leave | undefined,
    work: (guard: InputGuard) => Promise<T>,
  ): Promise<T> {
    const once = leave !== undefined;
    let shot: Shot | undefined;
    const call = this.session.begin(chatId);
    try {
      // A chat that has the session is first told of, or made to wait for, a person who took over;
      // only then is it gated, since a take over spends its approval. One that has not asks first.
      if (!this.session.holds(chatId)) await this.gate.pass(call, once);
      return await this.session.run(
        call,
        { label, reads, once, patch: leave === 'patch' },
        async (waiting) => {
          await this.gate.pass(call, once);
          await this.reach.need(level, {
            waiting,
            signal: call.signal,
            alone: () => this.session.soleCall(),
          });
        },
        async (guard) => {
          try {
            return await work(guard);
          } finally {
            if (once) shot = this.lastShot.get(chatId);
          }
        },
      );
    } finally {
      call.end();
      // The session ended with the call, but the next one points into the picture this one took.
      if (shot) this.lastShot.set(chatId, shot);
      this.reach.invalidate();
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

  /** Fails a call that could not go ahead whatever a person said, before they are asked. */
  mayAsk(chatId: string): void {
    if (this.mode() === 'disabled' || !this.deps.experimental()) throw new ScreenDisabledError();
    this.session.begin(chatId).end();
  }

  /**
   * Whether the call's input would reach the Patch app, which asks a person about this call alone. False where
   * the call fails or asks for the screen first: input is judged again as it is sent. `keys` are what it presses,
   * for the app's own shortcuts reach it whatever has the keyboard.
   */
  async reachesPatch(chatId: string, aim: ScreenAim, keys: string[] = []): Promise<boolean> {
    if (this.mode() === 'disabled' || !this.deps.experimental()) return false;
    this.session.begin(chatId).end();
    const reaches =
      keys.some(isPatchHotkey) ||
      (await this.deps.driver.reachesPatch(
        typeof aim === 'object' && 'pointer' in aim
          ? { pointer: this.onScreen(chatId, aim.pointer) }
          : aim,
      ));
    if (!reaches) return false;
    // They may take a while to answer: the picture the call was aimed at outlives the session meanwhile.
    const shot = this.lastShot.get(chatId);
    this.session.rest(chatId);
    if (shot) this.lastShot.set(chatId, shot);
    return true;
  }

  /** The control `ref` names, as the chat last read it. */
  seen(chatId: string, ref: string): { app: string; element: ScreenElement } | undefined {
    const look = this.lastLook?.chatId === chatId ? this.lastLook : undefined;
    const element = look?.elements.find((e) => e.ref === ref);
    return look && element && { app: look.app, element };
  }

  async open(chatId: string, target: { app?: string; path?: string; url?: string }, leave?: Leave) {
    const given = [target.app, target.path, target.url].filter((v) => v !== undefined);
    if (given.length !== 1) throw new Error('give exactly one of app, path or url');
    const what = target.app ?? target.path ?? target.url ?? '';
    return this.act(chatId, `Opening ${what}`, 'controls', false, leave, async (guard) => {
      await guard.step();
      await this.deps.driver.open(target);
      this.reach.invalidate();
      const p = await this.deps.driver.probe();
      const front = p.apps.find((a) => a.front);
      return front ? { frontApp: front.name } : {};
    });
  }

  look(
    chatId: string,
    opts: { app?: string; maxChars?: number },
    leave?: Leave,
  ): Promise<ScreenLook> {
    const label = `Reading ${opts.app ?? 'the front app'}`;
    return this.act(chatId, label, 'controls', true, leave, async () => {
      const look = await this.deps.driver.look({
        ...(opts.app !== undefined ? { app: opts.app } : {}),
        maxChars: opts.maxChars ?? 50_000,
      });
      this.lastLook = { ...look, chatId };
      return look;
    });
  }

  actOn(
    chatId: string,
    ref: string,
    action: ScreenAction,
    value?: string,
    leave?: Leave,
  ): Promise<{ element: ScreenElement }> {
    const verb = {
      press: 'Pressing',
      focus: 'Focusing',
      set_value: 'Setting',
      show_menu: 'Opening the menu of',
      raise: 'Raising',
    }[action];
    return this.act(chatId, `${verb} a control`, 'controls', false, leave, async (guard) => {
      await guard.step();
      return { element: await this.deps.driver.act(ref, action, value, guard) };
    });
  }

  async screenshot(chatId: string, leave?: Leave) {
    return this.act(chatId, 'Looking at the screen', 'full', true, leave, () =>
      this.capture(chatId),
    );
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

  async mouse(chatId: string, req: PointerRequest, leave?: Leave) {
    const label = {
      click: 'Clicking',
      double_click: 'Double-clicking',
      right_click: 'Right-clicking',
      move: 'Moving the mouse',
      drag: 'Dragging',
      scroll: 'Scrolling',
    }[req.action];
    return this.act(chatId, label, 'full', false, leave, async (guard) => {
      await this.deps.driver.pointer(this.onScreen(chatId, req), guard);
      return this.capture(chatId);
    });
  }

  /** `req`, made in the chat's last screenshot, in the screen's own coordinates. */
  private onScreen(chatId: string, req: PointerRequest): PointerRequest {
    const shot = this.lastShot.get(chatId);
    if (!shot)
      throw new Error(
        'take a screenshot with patch_screen_screenshot first: coordinates are in the last screenshot',
      );
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < shot.width && y < shot.height;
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
    return {
      action: req.action,
      x: at.x,
      y: at.y,
      ...(to ? { toX: to.x, toY: to.y } : {}),
      ...(req.scrollX !== undefined ? { scrollX: req.scrollX } : {}),
      ...(req.scrollY !== undefined ? { scrollY: req.scrollY } : {}),
    };
  }

  keys(chatId: string, keys: string[], leave?: Leave) {
    return this.act(
      chatId,
      `Pressing ${keys.join(', ')}`,
      'controls',
      false,
      leave,
      async (guard) => {
        await this.deps.driver.keys(keys, guard);
        return {};
      },
    );
  }

  type(chatId: string, text: string, leave?: Leave) {
    return this.act(chatId, 'Typing', 'controls', false, leave, async (guard) => {
      await this.deps.driver.type(text, guard);
      return {};
    });
  }

  close(): void {
    this.deps.driver.close();
  }
}
