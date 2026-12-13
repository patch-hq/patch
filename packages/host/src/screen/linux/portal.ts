// Wayland: input and capture go through xdg-desktop-portal. A RemoteDesktop session (with
// ScreenCast sources) is the desktop asking the person at the computer to allow Patch. Only an
// agent's input or screenshot, which has passed the Screen control gate, starts that request;
// a status check never does. Until they accept, the driver reports `blocked: portal` and
// exactly one request is outstanding.
// The portal's restore token is kept (mode 600) so a later session is not asked again.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import {
  ScreenBlockedError,
  ScreenDriverError,
  ScreenUnavailableError,
  type InputGuard,
  type PointerRequest,
  type ScreenBlocked,
  type ScreenShot,
} from '../driver.js';
import {
  charKey,
  charNeedsShift,
  keysymNumber,
  modifierKeysym,
  parseChord,
  type Modifier,
} from './keys.js';
import { pngSize, scaleToFit } from './geometry.js';
import {
  BusError,
  RunError,
  dict,
  unwrap,
  variant,
  type BusConn,
  type LinuxDeps,
} from './types.js';
import { wheelClicks } from './x11.js';
import { fileURLToPath } from 'node:url';
import { readFile, rm } from 'node:fs/promises';

const PORTAL = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const REMOTE = 'org.freedesktop.portal.RemoteDesktop';
const CAST = 'org.freedesktop.portal.ScreenCast';
const SHOT = 'org.freedesktop.portal.Screenshot';
const REQUEST = 'org.freedesktop.portal.Request';
const SESSION = 'org.freedesktop.portal.Session';

export const PORTAL_BLOCK: ScreenBlocked = {
  permission: 'portal',
  label: 'Screen control permission',
  canOpenSettings: false,
};
export const PORTAL_PACKAGE_BLOCK: ScreenBlocked = {
  permission: 'package',
  label: 'xdg-desktop-portal with RemoteDesktop (package)',
  canOpenSettings: false,
};
export const IMAGEMAGICK_BLOCK: ScreenBlocked = {
  permission: 'package',
  label: 'ImageMagick (package)',
  canOpenSettings: false,
};

/** After the person says no, the prompt is not raised again for this long. */
const DECLINED_COOLDOWN_MS = 5 * 60_000;
/** A prompt nobody answered is dropped (and may be asked again) after this long. */
const PENDING_MAX_MS = 10 * 60_000;
/** After the portal itself failed, wait before trying again. */
const FAILED_COOLDOWN_MS = 60_000;

const BTN_LEFT = 0x110;
const BTN_RIGHT = 0x111;

export interface PortalOptions {
  deps: LinuxDeps;
  logger: Logger;
  stateDir: string;
  /** Called to decide whether a session may be requested at all (the host's mode is not Disabled). */
  enabled?: () => boolean;
}

type State =
  | { kind: 'idle' }
  | { kind: 'pending'; since: number }
  | {
      kind: 'ready';
      conn: BusConn;
      session: string;
      stream: number | undefined;
      size: { width: number; height: number } | undefined;
    }
  | { kind: 'declined'; at: number }
  | { kind: 'failed'; at: number; reason: string; block: ScreenBlocked };

export class PortalBackend {
  private state: State = { kind: 'idle' };
  private outstanding = 0;
  private readonly tokenFile: string;
  private counter = 0;
  private idleConn: Promise<BusConn> | undefined;

  constructor(private readonly opts: PortalOptions) {
    this.tokenFile = join(opts.stateDir, 'screen-portal-token');
  }

  /** Number of session requests in flight right now (never more than one). */
  get requestsOutstanding(): number {
    return this.outstanding;
  }

  // ---- restore token --------------------------------------------------------------------

  private readToken(): string | undefined {
    try {
      const t = readFileSync(this.tokenFile, 'utf8').trim();
      return t === '' ? undefined : t;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      // A re-derivable store: it never takes the host down; the next prompt makes a new one.
      this.opts.logger.error(
        { err: String(err), file: this.tokenFile },
        'cannot read the screen-control restore token; the person will be asked again',
      );
      return undefined;
    }
  }

  private writeToken(token: string): void {
    try {
      mkdirSync(this.opts.stateDir, { recursive: true });
      const tmp = `${this.tokenFile}.${process.pid}.tmp`;
      writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.tokenFile);
    } catch (err) {
      this.opts.logger.error(
        { err: String(err), file: this.tokenFile },
        'cannot save the screen-control restore token; the person will be asked again next time',
      );
    }
  }

  // ---- the session ----------------------------------------------------------------------

  /**
   * Where the session stands. With `start`, also asks the person (a request is started when none
   * is in flight and none was refused recently); without it, never does. Never waits for them.
   */
  status(start: boolean): { ready: true } | { ready: false; block: ScreenBlocked; reason: string } {
    const now = this.opts.deps.now();
    const s = this.state;
    switch (s.kind) {
      case 'ready':
        return { ready: true };
      case 'pending':
        return { ready: false, block: PORTAL_BLOCK, reason: WAITING };
      case 'declined':
        if (start && now - s.at > DECLINED_COOLDOWN_MS) return this.startRequest();
        return {
          ready: false,
          block: PORTAL_BLOCK,
          reason:
            'The screen-control prompt was declined; Patch asks again when an agent next uses the screen',
        };
      case 'failed':
        if (start && now - s.at > FAILED_COOLDOWN_MS) return this.startRequest();
        return { ready: false, block: s.block, reason: s.reason };
      case 'idle':
        if (start) return this.startRequest();
        return { ready: false, block: PORTAL_BLOCK, reason: NOT_ASKED };
    }
  }

  private startRequest(): { ready: false; block: ScreenBlocked; reason: string } {
    if (this.opts.enabled && !this.opts.enabled()) {
      return { ready: false, block: PORTAL_BLOCK, reason: 'Screen control is off on this host' };
    }
    if (this.outstanding === 0) {
      this.state = { kind: 'pending', since: this.opts.deps.now() };
      this.outstanding += 1;
      void this.openSession()
        .catch((err) => this.fail(err))
        .finally(() => {
          this.outstanding -= 1;
        });
    }
    return { ready: false, block: PORTAL_BLOCK, reason: WAITING };
  }

  private fail(err: unknown): void {
    const now = this.opts.deps.now();
    if (err instanceof DeclinedError) {
      this.opts.logger.info({}, 'screen-control prompt declined');
      this.state = { kind: 'declined', at: now };
      return;
    }
    if (err instanceof UnansweredError) {
      // Nobody at the computer: the request is closed, and the next agent action asks again.
      this.opts.logger.warn({}, err.message);
      this.state = { kind: 'idle' };
      return;
    }
    const noPortal =
      err instanceof BusError &&
      /ServiceUnknown|UnknownMethod|UnknownInterface|UnknownObject|NameHasNoOwner/.test(
        err.errorName,
      );
    const reason = noPortal
      ? 'This desktop has no xdg-desktop-portal with RemoteDesktop support; install xdg-desktop-portal and the portal for your desktop (xdg-desktop-portal-gnome, -kde or -wlr)'
      : `The desktop's screen-control portal failed: ${err instanceof Error ? err.message : String(err)}`;
    this.opts.logger.error({ err: String(err) }, 'screen-control portal session failed');
    this.state = {
      kind: 'failed',
      at: now,
      reason,
      block: noPortal ? PORTAL_PACKAGE_BLOCK : PORTAL_BLOCK,
    };
  }

  private token(): string {
    this.counter += 1;
    return `patch${process.pid}x${this.counter}x${this.opts.deps.now()}`;
  }

  /** One portal request: subscribe to its Response first, then call, then wait. */
  private async request(
    conn: BusConn,
    iface: string,
    member: string,
    head: unknown[],
    signature: string,
    options: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const handle = this.token();
    const sender = conn.uniqueName.replace(/^:/, '').replace(/\./g, '_');
    const path = `${PORTAL_PATH}/request/${sender}/${handle}`;
    let resolveResp!: (v: { code: number; results: Record<string, unknown> }) => void;
    const resp = new Promise<{ code: number; results: Record<string, unknown> }>((res) => {
      resolveResp = res;
    });
    const unsub = await conn.subscribe({ iface: REQUEST, member: 'Response', path }, (body) => {
      resolveResp({ code: Number(body[0]), results: dict(body[1]) });
    });
    try {
      await conn.call({
        destination: PORTAL,
        path: PORTAL_PATH,
        iface,
        member,
        signature,
        body: [...head, { ...options, handle_token: variant('s', handle) }],
      });
      let timer: NodeJS.Timeout | undefined;
      const unanswered = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UnansweredError(member)), PENDING_MAX_MS);
        timer.unref();
      });
      const { code, results } = await Promise.race([resp, unanswered]).finally(() =>
        clearTimeout(timer),
      );
      if (code === 1) throw new DeclinedError();
      if (code !== 0) throw new ScreenDriverError(`the portal ended ${member} with code ${code}`);
      return results;
    } finally {
      unsub();
    }
  }

  private async openSession(): Promise<void> {
    const conn = await this.opts.deps.buses.session();
    try {
      const created = await this.request(conn, REMOTE, 'CreateSession', [], 'a{sv}', {
        session_handle_token: variant('s', this.token()),
      });
      const session = String(created.session_handle ?? '');
      if (!session) throw new ScreenDriverError('the portal returned no session');
      const restore = this.readToken();
      await this.request(conn, REMOTE, 'SelectDevices', [session], 'oa{sv}', {
        types: variant('u', 3), // keyboard | pointer
        persist_mode: variant('u', 2), // until revoked
        ...(restore ? { restore_token: variant('s', restore) } : {}),
      });
      await this.request(conn, CAST, 'SelectSources', [session], 'oa{sv}', {
        types: variant('u', 1), // monitor
        multiple: variant('b', false),
      });
      const started = await this.request(conn, REMOTE, 'Start', [session, ''], 'osa{sv}', {});
      const token = started.restore_token;
      if (typeof token === 'string' && token !== '') this.writeToken(token);
      const streams = (started.streams as unknown[] | undefined) ?? [];
      const first = streams[0] as [number, Record<string, unknown>] | undefined;
      const size = first ? (dict(first[1]).size as [number, number] | undefined) : undefined;
      await conn.subscribe({ iface: SESSION, member: 'Closed', path: session }, () => {
        this.opts.logger.warn({}, 'the screen-control portal session was closed by the desktop');
        if (this.state.kind === 'ready' && this.state.session === session) {
          this.state.conn.close();
          this.state = { kind: 'idle' };
        }
      });
      this.state = {
        kind: 'ready',
        conn,
        session,
        stream: first ? Number(first[0]) : undefined,
        size: size ? { width: Number(size[0]), height: Number(size[1]) } : undefined,
      };
      this.opts.logger.info({ stream: first?.[0] }, 'screen-control portal session started');
    } catch (err) {
      conn.close();
      throw err;
    }
  }

  private ready(): Extract<State, { kind: 'ready' }> {
    const st = this.status(true);
    if (!st.ready) throw new ScreenBlockedError(st.block);
    return this.state as Extract<State, { kind: 'ready' }>;
  }

  private async notify(member: string, signature: string, ...args: unknown[]): Promise<void> {
    const s = this.ready();
    try {
      await s.conn.call({
        destination: PORTAL,
        path: PORTAL_PATH,
        iface: REMOTE,
        member,
        signature,
        body: [s.session, {}, ...args],
      });
    } catch (err) {
      throw new ScreenDriverError(
        `the portal refused ${member}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ---- input ----------------------------------------------------------------------------

  private async move(x: number, y: number): Promise<void> {
    const s = this.ready();
    if (s.stream === undefined)
      throw new ScreenDriverError(
        'the portal gave no screen to point at; the pointer cannot be placed',
      );
    await this.notify('NotifyPointerMotionAbsolute', 'oa{sv}udd', s.stream, x, y);
  }

  private button(code: number, down: boolean): Promise<void> {
    return this.notify('NotifyPointerButton', 'oa{sv}iu', code, down ? 1 : 0);
  }

  async pointer(req: PointerRequest, guard: InputGuard): Promise<void> {
    this.ready();
    const click = async (code: number, times: number) => {
      for (let i = 0; i < times; i++) {
        await guard.input(() => this.button(code, true));
        try {
          await this.opts.deps.sleep(30);
        } finally {
          await guard.release(() => this.button(code, false));
        }
        if (i + 1 < times) await this.opts.deps.sleep(80);
      }
    };
    switch (req.action) {
      case 'move':
        await guard.input(() => this.move(req.x, req.y));
        return;
      case 'click':
      case 'double_click':
      case 'right_click':
        await guard.input(() => this.move(req.x, req.y));
        await click(
          req.action === 'right_click' ? BTN_RIGHT : BTN_LEFT,
          req.action === 'double_click' ? 2 : 1,
        );
        return;
      case 'drag': {
        if (req.toX === undefined || req.toY === undefined)
          throw new ScreenDriverError('drag needs toX and toY');
        const { toX, toY } = req;
        await guard.input(() => this.move(req.x, req.y));
        await guard.input(() => this.button(BTN_LEFT, true));
        try {
          for (let i = 1; i <= 8; i++) {
            const f = i / 8;
            await guard.input(() =>
              this.move(req.x + (toX - req.x) * f, req.y + (toY - req.y) * f),
            );
            await this.opts.deps.sleep(15);
          }
        } finally {
          await guard.release(() => this.button(BTN_LEFT, false));
        }
        return;
      }
      case 'scroll': {
        await guard.input(() => this.move(req.x, req.y));
        const sy = req.scrollY ?? 0;
        const sx = req.scrollX ?? 0;
        if (sy !== 0) {
          await guard.input(() =>
            this.notify(
              'NotifyPointerAxisDiscrete',
              'oa{sv}ui',
              0,
              Math.sign(sy) * wheelClicks(sy),
            ),
          );
        }
        if (sx !== 0) {
          await guard.input(() =>
            this.notify(
              'NotifyPointerAxisDiscrete',
              'oa{sv}ui',
              1,
              Math.sign(sx) * wheelClicks(sx),
            ),
          );
        }
        return;
      }
    }
  }

  private keysym(sym: number, down: boolean): Promise<void> {
    return this.notify('NotifyKeyboardKeysym', 'oa{sv}iu', sym, down ? 1 : 0);
  }

  private async press(mods: Modifier[], key: string, guard: InputGuard): Promise<void> {
    const down: number[] = [];
    try {
      for (const m of mods) {
        await guard.input(() => this.keysym(modifierKeysym(m), true));
        down.push(modifierKeysym(m));
      }
      const sym = keysymNumber(key);
      await guard.input(() => this.keysym(sym, true));
      await guard.release(() => this.keysym(sym, false));
    } finally {
      for (const m of down.reverse()) await guard.release(() => this.keysym(m, false));
    }
  }

  async keys(keys: string[], guard: InputGuard): Promise<void> {
    this.ready();
    const chords = keys.map((k) => parseChord(k));
    for (let i = 0; i < chords.length; i++) {
      if (i > 0) await this.opts.deps.humanDelay();
      const c = chords[i] as (typeof chords)[number];
      await this.press(c.mods, c.key, guard);
    }
  }

  async type(text: string, guard: InputGuard): Promise<void> {
    this.ready();
    let first = true;
    for (const ch of text) {
      if (!first) await this.opts.deps.humanDelay();
      first = false;
      await this.press(charNeedsShift(ch) ? ['shift'] : [], charKey(ch), guard);
    }
  }

  // ---- capture --------------------------------------------------------------------------

  async screenshot(maxSide: number): Promise<ScreenShot> {
    const s = this.ready();
    const conn = s.conn;
    const results = await this.request(conn, SHOT, 'Screenshot', [''], 'sa{sv}', {
      interactive: variant('b', false),
    });
    const uri = String(results.uri ?? '');
    if (!uri.startsWith('file://'))
      throw new ScreenDriverError('the portal returned no screenshot file');
    const file = fileURLToPath(uri);
    let raw: Buffer;
    try {
      raw = await readFile(file);
    } finally {
      await rm(file, { force: true });
    }
    const real = pngSize(raw);
    const screen = s.size ?? real;
    // The Screenshot portal captures the whole desktop; input goes to the one monitor shared.
    // When they differ (more than one monitor), a point in the picture is not a point for the
    // pointer, so pixels are refused rather than clicked in the wrong place.
    const ratio = (w: number, h: number) => w / h;
    if (Math.abs(ratio(real.width, real.height) / ratio(screen.width, screen.height) - 1) > 0.01) {
      throw new ScreenUnavailableError(
        `This desktop's screenshot (${real.width}×${real.height}) covers more than the monitor shared for input (${screen.width}×${screen.height}), so screenshots and mouse actions are off here. Use patch_screen_look and patch_screen_act instead.`,
      );
    }
    const to = scaleToFit(screen.width, screen.height, maxSide);
    if (to.width === real.width && to.height === real.height) {
      return {
        png: raw,
        width: real.width,
        height: real.height,
        screenWidth: screen.width,
        screenHeight: screen.height,
      };
    }
    let png: Buffer;
    try {
      png = (
        await this.opts.deps.run(
          'convert',
          ['png:-', '-resize', `${to.width}x${to.height}!`, 'png:-'],
          {
            binary: true,
            timeoutMs: 30_000,
            stdin: raw,
          },
        )
      ).stdoutBytes;
    } catch (err) {
      if (err instanceof RunError) {
        if (err.missing) throw new ScreenBlockedError(IMAGEMAGICK_BLOCK);
        throw new ScreenDriverError(err.message);
      }
      throw err;
    }
    const got = pngSize(png);
    return {
      png,
      width: got.width,
      height: got.height,
      screenWidth: screen.width,
      screenHeight: screen.height,
    };
  }

  // ---- idle -----------------------------------------------------------------------------

  async lastInputAt(): Promise<number | undefined> {
    // One connection however many ask at once.
    const pending = (this.idleConn ??= this.opts.deps.buses.session());
    let conn: BusConn;
    try {
      conn = await pending;
    } catch (err) {
      if (this.idleConn === pending) this.idleConn = undefined;
      this.opts.logger.warn({ err: String(err) }, 'cannot reach the session bus to read idle time');
      return undefined;
    }
    try {
      // The clock is read before asking, so the answer is never later than the real input.
      const asked = this.opts.deps.now();
      const r = await conn.call({
        destination: 'org.gnome.Mutter.IdleMonitor',
        path: '/org/gnome/Mutter/IdleMonitor/Core',
        iface: 'org.gnome.Mutter.IdleMonitor',
        member: 'GetIdletime',
      });
      const idle = Number(unwrap(r[0]));
      return Number.isFinite(idle) ? asked - idle : undefined;
    } catch (err) {
      if (
        err instanceof BusError &&
        /ServiceUnknown|NameHasNoOwner|UnknownObject|UnknownMethod/.test(err.errorName)
      ) {
        return undefined; // not GNOME: the platform cannot say
      }
      conn.close();
      if (this.idleConn === pending) this.idleConn = undefined;
      throw err;
    }
  }

  close(): void {
    void this.idleConn?.then(
      (c) => c.close(),
      () => undefined, // a connection that never opened has nothing to close
    );
    this.idleConn = undefined;
    if (this.state.kind === 'ready') this.state.conn.close();
    this.state = { kind: 'idle' };
  }
}

class DeclinedError extends Error {
  constructor() {
    super('the screen-control prompt was declined');
  }
}

class UnansweredError extends Error {
  constructor(member: string) {
    super(
      `the screen-control prompt (${member}) went unanswered for ${PENDING_MAX_MS / 60_000} minutes; closed it`,
    );
  }
}

const WAITING =
  'Waiting for permission on the screen: someone at this computer has to accept the prompt';
const NOT_ASKED =
  'Screenshots, mouse and keyboard need permission at the screen; Patch asks there when an agent first uses them';
