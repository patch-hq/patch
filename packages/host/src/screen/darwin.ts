// macOS Screen control driver: talks to the signed `patch-screen` helper that ships inside
// `Patch Host.app/Contents/MacOS/` (spec/02 § Screen control — Platform helpers).

import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Logger } from 'pino';
import {
  ScreenDriverError,
  ScreenRefNotFoundError,
  ScreenUnavailableError,
  type InputGuard,
  type PointerRequest,
  type ScreenAction,
  type ScreenBlocked,
  type ScreenDriver,
  type ScreenElement,
  type ScreenLook,
  type ScreenProbe,
  type ScreenShot,
} from './driver.js';

const run = promisify(execFile);
const REQUEST_TIMEOUT_MS = 30_000;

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
  close(): void;
}

/** One long-lived helper process, answering one request at a time in order. */
export function startHelper(path: string, logger: Logger): Helper {
  let child: ChildProcessWithoutNullStreams | undefined;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  const ensure = (): ChildProcessWithoutNullStreams => {
    if (child && child.exitCode === null) return child;
    const c = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    createInterface({ input: c.stdout }).on('line', (line) => {
      let msg: { id?: number; ok?: boolean; result?: unknown; code?: string; message?: string };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        logger.error({ line }, 'patch-screen wrote something that is not JSON');
        return;
      }
      const w = msg.id !== undefined ? waiting.get(msg.id) : undefined;
      if (!w) return;
      waiting.delete(msg.id as number);
      clearTimeout(w.timer);
      if (msg.ok) w.resolve(msg.result);
      else if (msg.code === 'ref_not_found')
        w.reject(new ScreenRefNotFoundError(String(msg.message)));
      else if (msg.code === 'screen_unavailable')
        w.reject(new ScreenUnavailableError(String(msg.message)));
      else w.reject(new ScreenDriverError(msg.message ?? 'patch-screen failed'));
    });
    c.stderr.on('data', (d: Buffer) =>
      logger.warn({ stderr: d.toString().trim() }, 'patch-screen'),
    );
    c.on('exit', (code, signal) => {
      for (const [id, w] of waiting) {
        clearTimeout(w.timer);
        w.reject(new ScreenDriverError(`patch-screen exited (${signal ?? code}) before answering`));
        waiting.delete(id);
      }
    });
    child = c;
    return c;
  };
  return {
    call(cmd, args = {}) {
      const c = ensure();
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(
            new ScreenDriverError(
              `patch-screen did not answer "${cmd}" within ${REQUEST_TIMEOUT_MS / 1000}s`,
            ),
          );
        }, REQUEST_TIMEOUT_MS);
        waiting.set(id, { resolve, reject, timer });
        c.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
      });
    },
    close() {
      child?.kill();
      child = undefined;
    },
  };
}

export function createDarwinScreenDriver(opts: {
  logger: Logger;
  helper?: Helper;
  open?: (args: string[]) => Promise<void>;
}): ScreenDriver {
  let helper = opts.helper;
  const h = (): Helper => (helper ??= startHelper(screenHelperPath(), opts.logger));
  const openCmd = opts.open ?? (async (args: string[]) => void (await run('/usr/bin/open', args)));
  const mouse = (kind: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
    h().call('mouse', { kind, x, y, ...extra });

  return {
    async probe() {
      return (await h().call('probe')) as ScreenProbe;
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
    async act(ref: string, action: ScreenAction, value?: string) {
      return (await h().call('act', {
        ref,
        action,
        ...(value !== undefined ? { value } : {}),
      })) as ScreenElement;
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
      await guard.step();
      await mouse('move', x, y);
      switch (req.action) {
        case 'move':
          return;
        case 'click':
        case 'right_click': {
          const button = req.action === 'right_click' ? 'right' : 'left';
          await guard.step();
          await mouse('down', x, y, { button });
          await pause(60);
          await guard.step();
          await mouse('up', x, y, { button });
          return;
        }
        case 'double_click':
          for (const clicks of [1, 2]) {
            await guard.step();
            await mouse('down', x, y, { clicks });
            await guard.step();
            await mouse('up', x, y, { clicks });
            await pause(80);
          }
          return;
        case 'drag': {
          if (req.toX === undefined || req.toY === undefined)
            throw new ScreenDriverError('drag needs toX and toY');
          await guard.step();
          await mouse('down', x, y);
          const steps = 12;
          for (let i = 1; i <= steps; i++) {
            await guard.step();
            await mouse('drag', x + ((req.toX - x) * i) / steps, y + ((req.toY - y) * i) / steps);
            await pause(16);
          }
          await guard.step();
          await mouse('up', req.toX, req.toY);
          return;
        }
        case 'scroll':
          await guard.step();
          await mouse('scroll', x, y, { scrollX: req.scrollX ?? 0, scrollY: req.scrollY ?? 0 });
          return;
      }
    },
    async keys(keys: string[], guard: InputGuard) {
      for (const chord of keys) {
        const { key, modifiers } = parseChord(chord);
        await guard.step();
        await h().call('key', { key, modifiers, down: true });
        await guard.step();
        await h().call('key', { key, modifiers, down: false });
        await human();
      }
    },
    async type(text: string, guard: InputGuard) {
      for (const ch of text) {
        await guard.step();
        await h().call('char', { text: ch });
        await human();
      }
    },
    async lastInputAt() {
      const r = (await h().call('last-input')) as { at: number };
      return Math.round(r.at);
    },
    async openPermissionSettings(permission) {
      const pane = PANES[permission];
      if (!pane) throw new ScreenDriverError(`there is no system pane for ${permission}`);
      await openCmd([pane]);
    },
    close() {
      helper?.close();
    },
  };
}
