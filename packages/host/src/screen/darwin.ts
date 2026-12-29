// macOS Screen control driver: talks to the signed `patch-screen` helper that ships inside
// `Patch Host.app/Contents/MacOS/` (spec/02 § Screen control — Platform helpers).

import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PATCH_BUNDLE_IDS } from '@patch/wire';
import type { Logger } from 'pino';
import {
  pressedAt,
  ScreenDriverError,
  ScreenPatchError,
  ScreenRefNotFoundError,
  ScreenUnavailableError,
  type InputGuard,
  type PersonAction,
  type ScreenBanner,
  type PointerRequest,
  type ScreenBlocked,
  type ScreenDriver,
  type ScreenElement,
  type ScreenLook,
  type ScreenProbe,
  type ScreenShot,
} from './driver.js';

const run = promisify(execFile);
const REQUEST_TIMEOUT_MS = 30_000;
const REVEAL_SETTLE_MS = 700;

/**
 * Where the helper is: beside the host's own executable in an installed host, or the dev
 * build (`packages/host/build/native`, built by `pnpm --filter @patch/host build:native`).
 */
export function screenHelperPath(execPath = process.execPath): string {
  const installed = join(dirname(execPath), 'patch-screen');
  if (existsSync(installed)) return installed;
  const dev = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'build',
    'native',
    'patch-screen',
  );
  if (existsSync(dev)) return dev;
  throw new ScreenDriverError(
    `the patch-screen helper is missing from this install (looked in ${installed} and ${dev}); reinstall Patch`,
  );
}

/**
 * macOS 27.3 split the old Accessibility list in two: "Accessibility" is now only for assistive
 * apps holding Apple's entitlement, and every other app that controls the Mac is allowed under
 * "System & App Protection Override" (still the Privacy_Accessibility pane). Such an app never
 * gets the system prompt there, so it has to be added with + or by dragging it in.
 */
export const OVERRIDE_LIST = 'System & App Protection Override';

/** True from macOS 27.3, where Accessibility for a non-assistive app lives in OVERRIDE_LIST. */
export function usesOverrideList(productVersion: string): boolean {
  const [major = 0, minor = 0] = productVersion.split('.').map((n) => Number.parseInt(n, 10));
  return major > 27 || (major === 27 && minor >= 3);
}

/** The `.app` the helper ships in, which is what the person adds to the list; none in a dev build. */
export function hostAppBundle(helperPath: string): string | undefined {
  const macos = dirname(helperPath);
  const bundle = dirname(dirname(macos));
  return macos.endsWith('/Contents/MacOS') && bundle.endsWith('.app') ? bundle : undefined;
}

const PANES: Partial<Record<ScreenBlocked['permission'], string>> = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'screen-recording':
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
};

/** `"Meta+Shift+k"` → modifiers and key. */
export function parseChord(chord: string): { key: string; modifiers: string[] } {
  const parts = chord.split('+').filter((p) => p.length > 0);
  if (chord.endsWith('++')) parts.push('+');
  const key = parts.pop();
  if (!key) throw new ScreenDriverError(`"${chord}" is not a key`);
  return { key, modifiers: parts };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const human = () => pause(15 + Math.random() * 25);

export interface Helper {
  call(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
  /**
   * Set what the computer shows (null clears it). The helper owns the picture and this owns
   * what it should be: after any restart the last banner is put back before any other request
   * is sent, and a call fails if that cannot be done.
   */
  show(banner: ScreenBanner | null): Promise<void>;
  /** The one listener for what a person does at the computer. */
  onEvent(listener: (action: PersonAction) => void): void;
  /** Stop the process; it starts again at once if a banner is shown. */
  restart(): void;
  close(): void;
}

const PERSON_ACTIONS: readonly string[] = ['take-over', 'hand-back', 'stop'];

interface Waiting {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** One helper process and the requests it has yet to answer. */
interface Child {
  proc: ChildProcessWithoutNullStreams;
  waiting: Map<number, Waiting>;
  /** Settles once the shown banner is back on the computer; rejects if it could not be. */
  restored: Promise<void>;
}

/** One long-lived helper process, answering one request at a time in order. */
export function startHelper(path: string, logger: Logger): Helper {
  let child: Child | undefined;
  let shown: ScreenBanner | null = null;
  let listener: ((action: PersonAction) => void) | undefined;
  let nextId = 1;
  const alive = (): boolean => child !== undefined && child.proc.exitCode === null;

  const failAll = (c: Child, why: string): void => {
    for (const [id, w] of c.waiting) {
      clearTimeout(w.timer);
      w.reject(new ScreenDriverError(why));
      c.waiting.delete(id);
    }
  };
  const drop = (c: Child): void => {
    if (child === c) child = undefined;
    c.proc.kill('SIGKILL');
  };
  const send = (c: Child, cmd: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        c.waiting.delete(id);
        reject(
          new ScreenDriverError(
            `patch-screen did not answer "${cmd}" within ${REQUEST_TIMEOUT_MS / 1000}s; restarting it`,
          ),
        );
        // It answers in order, so one stuck request holds up every later one: start afresh.
        logger.error({ cmd }, 'patch-screen stuck; restarting it');
        drop(c);
      }, REQUEST_TIMEOUT_MS);
      c.waiting.set(id, { resolve, reject, timer });
      c.proc.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
    });
  };

  const spawnChild = (): Child => {
    const proc = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const c: Child = { proc, waiting: new Map(), restored: Promise.resolve() };
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg: {
        id?: number;
        ok?: boolean;
        result?: unknown;
        code?: string;
        message?: string;
        event?: string;
      };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        logger.error({ line }, 'patch-screen wrote something that is not JSON');
        return;
      }
      if (msg.event !== undefined) {
        if (PERSON_ACTIONS.includes(msg.event)) listener?.(msg.event as PersonAction);
        else
          logger.error({ event: msg.event }, 'patch-screen sent an event this host does not know');
        return;
      }
      const w = msg.id !== undefined ? c.waiting.get(msg.id) : undefined;
      if (!w) return;
      c.waiting.delete(msg.id as number);
      clearTimeout(w.timer);
      if (msg.ok) w.resolve(msg.result);
      else if (msg.code === 'ref_not_found')
        w.reject(new ScreenRefNotFoundError(String(msg.message)));
      else if (msg.code === 'patch_app') w.reject(new ScreenPatchError());
      else if (msg.code === 'screen_unavailable')
        w.reject(new ScreenUnavailableError(String(msg.message)));
      else w.reject(new ScreenDriverError(msg.message ?? 'patch-screen failed'));
    });
    proc.stderr.on('data', (d: Buffer) =>
      logger.warn({ stderr: d.toString().trim() }, 'patch-screen'),
    );
    proc.on('exit', (code, signal) => {
      if (child === c) child = undefined;
      failAll(c, `patch-screen exited (${signal ?? code}) before answering`);
    });
    // A helper that cannot start, or a write to one that just died, fails the calls; it never
    // takes the host down.
    proc.on('error', (err) => {
      logger.error({ err: err.message }, 'patch-screen failed');
      if (child === c) child = undefined;
      failAll(c, `patch-screen failed: ${err.message}`);
    });
    proc.stdin.on('error', (err) => {
      logger.error({ err: err.message }, 'patch-screen stopped reading');
      proc.kill();
    });
    child = c;
    if (shown) {
      c.restored = send(c, 'show', { banner: shown }).then(
        () => undefined,
        (err: unknown) => {
          drop(c);
          throw err;
        },
      );
    }
    return c;
  };
  const ensure = (): Child => (alive() ? child! : spawnChild());

  return {
    async call(cmd, args = {}) {
      const c = ensure();
      await c.restored;
      return send(c, cmd, args);
    },
    async show(banner) {
      const before = shown;
      shown = banner;
      try {
        if (banner === null && !alive()) return;
        const fresh = !alive();
        const c = ensure();
        await c.restored;
        if (!fresh) await send(c, 'show', { banner });
      } catch (err) {
        // A clear that failed stays cleared, and so does one that came after this banner: the next
        // helper must not draw a session that has ended.
        if (banner !== null && shown === banner) shown = before;
        throw err;
      }
    },
    onEvent(l) {
      listener = l;
    },
    restart() {
      if (child) drop(child);
      if (shown)
        ensure().restored.catch((err: Error) =>
          logger.error({ err: err.message }, 'patch-screen could not show the session again'),
        );
    },
    close() {
      shown = null;
      if (child) drop(child);
    },
  };
}

export function createDarwinScreenDriver(opts: {
  logger: Logger;
  helper?: Helper;
  open?: (args: string[]) => Promise<void>;
  /** `sw_vers -productVersion`, e.g. "27.3". */
  productVersion?: () => Promise<string>;
  /** The `.app` to show in Finder for the person to add. */
  appBundle?: () => string | undefined;
}): ScreenDriver {
  let helper = opts.helper;
  let listener: ((action: PersonAction) => void) | undefined;
  const h = (): Helper => {
    if (!helper) {
      helper = startHelper(screenHelperPath(), opts.logger);
      helper.onEvent((action) => listener?.(action));
    }
    return helper;
  };
  helper?.onEvent((action) => listener?.(action));
  const openCmd = opts.open ?? (async (args: string[]) => void (await run('/usr/bin/open', args)));
  let version: Promise<string> | undefined;
  const productVersion = () =>
    (version ??= (
      opts.productVersion ??
      (async () => (await run('/usr/bin/sw_vers', ['-productVersion'])).stdout.trim())
    )());
  const appBundle = opts.appBundle ?? (() => hostAppBundle(screenHelperPath()));
  const openSettings = async (permission: ScreenBlocked['permission']): Promise<void> => {
    const pane = PANES[permission];
    if (!pane) throw new ScreenDriverError(`there is no system pane for ${permission}`);
    // Neither list offers an app the system has not prompted for, so show the person the app
    // to drag in (or pick with +): it lives in a hidden folder the + picker would not show.
    // Finder first, then the pane, so the pane is what ends up in front; Finder activates a
    // moment after `open` returns, hence the pause.
    const bundle = appBundle();
    if (bundle) {
      await openCmd(['-R', bundle]);
      await pause(REVEAL_SETTLE_MS);
    }
    await openCmd([pane]);
  };
  const mouse = (kind: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
    h().call('mouse', { kind, x, y, ...extra });
  /** The helper judges these itself, in the same step as it posts: nothing can change in between. */
  const unlessAllowed = ({ patch }: Pick<InputGuard, 'patch'>) =>
    patch ? {} : { refuse: PATCH_BUNDLE_IDS };

  return {
    async probe() {
      const p = (await h().call('probe')) as ScreenProbe;
      if (p.blocked?.permission === 'accessibility' && usesOverrideList(await productVersion())) {
        return { ...p, blocked: { ...p.blocked, label: OVERRIDE_LIST } };
      }
      return p;
    },
    async open(target) {
      if (target.app !== undefined) await openCmd(['-a', target.app]);
      else if (target.path !== undefined) await openCmd([target.path]);
      else if (target.url !== undefined) await openCmd([target.url]);
    },
    async look({ app, maxChars }) {
      return (await h().call('look', {
        ...(app !== undefined ? { app } : {}),
        maxChars,
      })) as ScreenLook;
    },
    async act(ref, action, value, guard) {
      return (await h().call('act', {
        ref,
        action,
        ...(value !== undefined ? { value } : {}),
        ...unlessAllowed(guard),
      })) as ScreenElement;
    },
    async reachesPatch(aim) {
      const at = aim === 'keyboard' ? {} : 'ref' in aim ? aim : { points: pressedAt(aim.pointer) };
      const r = (await h().call('aims', { ...at, apps: PATCH_BUNDLE_IDS })) as { any: boolean };
      return r.any;
    },
    async screenshot(maxSide: number): Promise<ScreenShot> {
      const r = (await h().call('screenshot', { maxSide })) as {
        png: string;
        width: number;
        height: number;
        screenWidth: number;
        screenHeight: number;
      };
      return { ...r, png: Buffer.from(r.png, 'base64') };
    },
    async pointer(req: PointerRequest, guard: InputGuard) {
      const { x, y } = req;
      const unless = unlessAllowed(guard);
      await guard.input(() => mouse('move', x, y));
      switch (req.action) {
        case 'move':
          return;
        case 'click':
        case 'right_click': {
          const button = req.action === 'right_click' ? 'right' : 'left';
          await guard.input(() => mouse('down', x, y, { button, ...unless }));
          try {
            await pause(60);
          } finally {
            await guard.release(() => mouse('up', x, y, { button }));
          }
          return;
        }
        case 'double_click':
          for (const clicks of [1, 2]) {
            await guard.input(() => mouse('down', x, y, { clicks, ...unless }));
            await guard.release(() => mouse('up', x, y, { clicks }));
            await pause(80);
          }
          return;
        case 'drag': {
          if (req.toX === undefined || req.toY === undefined)
            throw new ScreenDriverError('drag needs toX and toY');
          const toX = req.toX;
          const toY = req.toY;
          await guard.input(() => mouse('down', x, y, unless));
          let last = { x, y };
          try {
            const steps = 12;
            for (let i = 1; i <= steps; i++) {
              last = { x: x + ((toX - x) * i) / steps, y: y + ((toY - y) * i) / steps };
              const at = last;
              await guard.input(() => mouse('drag', at.x, at.y, i === steps ? unless : {}));
              await pause(16);
            }
          } catch (err) {
            // Dropped back where it came from: never on the Patch app, which nobody allowed.
            if (err instanceof ScreenPatchError) last = { x, y };
            throw err;
          } finally {
            // The button is never left held, whatever stopped the drag.
            await guard.release(() => mouse('up', last.x, last.y));
          }
          return;
        }
        case 'scroll':
          await guard.input(() =>
            mouse('scroll', x, y, {
              scrollX: req.scrollX ?? 0,
              scrollY: req.scrollY ?? 0,
              ...unless,
            }),
          );
          return;
      }
    },
    async keys(keys: string[], guard: InputGuard) {
      for (const chord of keys) {
        const { key, modifiers } = parseChord(chord);
        await guard.input(() =>
          h().call('key', { key, modifiers, down: true, ...unlessAllowed(guard) }),
        );
        await guard.release(() => h().call('key', { key, modifiers, down: false }));
        await human();
      }
    },
    async type(text: string, guard: InputGuard) {
      for (const ch of text) {
        await guard.input(() => h().call('char', { text: ch, ...unlessAllowed(guard) }));
        await human();
      }
    },
    async personLastSeenAt() {
      const r = (await h().call('person-seen')) as { at: number | null };
      return r.at === null ? undefined : Math.floor(r.at);
    },
    async showSession(banner) {
      if (banner === null && !helper) return;
      await h().show(banner);
    },
    onPerson(l) {
      listener = l;
    },
    async openPermissionSettings(permission) {
      await openSettings(permission);
    },
    async requestPermission(permission) {
      if (!PANES[permission]) throw new ScreenDriverError(`macOS has no prompt for ${permission}`);
      await h().call('request', { permission });
      // From macOS 27.3 the Accessibility prompt is shown only to apps holding Apple's
      // com.apple.developer.assistive-technology entitlement; for anyone else the request is
      // dropped without a word (universalAccessAuthWarn logs phase=notEntitled). Put the place
      // the person can actually allow it in front of them.
      await openSettings(permission);
    },
    forget() {
      // macOS tells a process about a Screen Recording grant only when it next starts.
      helper?.restart();
    },
    close() {
      helper?.close();
    },
  };
}
