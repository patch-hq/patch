// Input that would reach the Patch app (spec/02 § Screen control — The Patch app): how each platform tells, before
// the call and again as it sends, and what it leaves unsent. No screen is touched: the helper and the programs are
// stand-ins.

import { tmpdir } from 'node:os';
import { isPatchProgram, PATCH_BUNDLE_IDS } from '@patch/wire';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { createDarwinScreenDriver } from '../src/screen/darwin.js';
import {
  ScreenPatchError,
  type InputGuard,
  type PointerRequest,
  type ScreenDriver,
} from '../src/screen/driver.js';
import { createLinuxScreenDriver } from '../src/screen/linux/index.js';
import { RunError, type BusConn } from '../src/screen/linux/types.js';

const logger = pino({ level: 'silent' });
const guard = (patch: boolean): InputGuard => ({
  patch,
  input: (post) => post(),
  step: async () => undefined,
  release: (post) => post(),
});
const CLICK: PointerRequest = { action: 'click', x: 10, y: 10 };
const DRAG: PointerRequest = { action: 'drag', x: 10, y: 10, toX: 90, toY: 90 };
const KINDS: Array<[string, (d: ScreenDriver, g: InputGuard) => Promise<unknown>]> = [
  ['a control', (d, g) => d.act(':1.5/x', 'press', undefined, g)],
  ['a click', (d, g) => d.pointer(CLICK, g)],
  ['a double click', (d, g) => d.pointer({ ...CLICK, action: 'double_click' }, g)],
  ['a right click', (d, g) => d.pointer({ ...CLICK, action: 'right_click' }, g)],
  ['a scroll', (d, g) => d.pointer({ ...CLICK, action: 'scroll', scrollY: 40 }, g)],
  ['a drag', (d, g) => d.pointer(DRAG, g)],
  ['a key', (d, g) => d.keys(['Enter'], g)],
  ['typing', (d, g) => d.type('a', g)],
];

describe('on a Mac', () => {
  type Sent = Record<string, unknown> & { cmd: string };
  /** A helper that refuses, as the real one does, what is told to keep off Patch where Patch is. */
  function mac(isPatch: (sent: Sent) => boolean) {
    const sent: Sent[] = [];
    const d = createDarwinScreenDriver({
      logger,
      helper: {
        call: async (cmd: string, args: Record<string, unknown> = {}) => {
          const req = { cmd, ...args };
          if (cmd === 'aims') return { any: isPatch(req) };
          if (args['refuse'] !== undefined && isPatch(req)) throw new ScreenPatchError();
          sent.push(req);
          return {};
        },
        onEvent() {},
        close() {},
      } as never,
    });
    return { d, sent };
  }

  it.each(KINDS)('keeps %s off the Patch app unless it was allowed', async (_name, run) => {
    const unasked = mac(() => true);
    await expect(run(unasked.d, guard(false))).rejects.toThrow(ScreenPatchError);
    expect(unasked.sent.filter((s) => s['kind'] !== 'move')).toEqual([]);
    const allowed = mac(() => true);
    await run(allowed.d, guard(true));
    expect(allowed.sent.length).toBeGreaterThan(0);
  });

  it('drops what it drags back where it was when the end is on Patch', async () => {
    const t = mac((s) => s['x'] === 90);
    await expect(t.d.pointer(DRAG, guard(false))).rejects.toThrow(ScreenPatchError);
    expect(t.sent.at(-1)).toMatchObject({ kind: 'up', x: 10, y: 10 });
  });

  it('asks the helper about the control, both ends of a drag, or the keyboard', async () => {
    const seen: Sent[] = [];
    const { d } = mac((s) => {
      seen.push(s);
      return true;
    });
    for (const aim of [
      { ref: 'e1' },
      { pointer: CLICK },
      { pointer: DRAG },
      { pointer: { ...CLICK, action: 'move' } },
      'keyboard',
    ] as const) {
      expect(await d.reachesPatch(aim)).toBe(true);
    }
    const from = { x: 10, y: 10 };
    const apps = PATCH_BUNDLE_IDS;
    expect(seen).toEqual([
      { cmd: 'aims', ref: 'e1', apps },
      { cmd: 'aims', points: [from], apps },
      { cmd: 'aims', points: [from, { x: 90, y: 90 }], apps },
      { cmd: 'aims', points: [], apps },
      { cmd: 'aims', apps },
    ]);
  });
});

describe('on Linux', () => {
  const PATCH = 7;
  const OTHER = 8;
  const FOCUSED = '9000';
  /** Patch has the control, the keyboard, and the screen from `patchFrom` on, unless said otherwise. */
  function linux(env: NodeJS.ProcessEnv, { patchFrom = 0, keyboard = PATCH } = {}) {
    const did: string[] = [];
    let at = 0;
    const bus: BusConn = {
      uniqueName: ':1.9',
      call: async (c) => {
        if (c.member === 'GetAddress') return ['unix:path=/x'];
        if (c.member === 'GetConnectionUnixProcessID') return [PATCH];
        if (c.member === 'Get') return [{ signature: 'b', value: true }];
        did.push(`bus ${c.member}`);
        throw new Error('no such control');
      },
      subscribe: async () => () => undefined,
      close: () => undefined,
    };
    const answer = ([what, arg]: string[]): string | undefined => {
      if (what === 'getmouselocation') return `X=${at}\nY=${at}\nSCREEN=0\nWINDOW=${at + 1}\n`;
      if (what === 'getwindowfocus') return `${FOCUSED}\n`;
      if (what !== 'getwindowpid') return undefined;
      const pid = arg === FOCUSED ? keyboard : Number(arg) > patchFrom ? PATCH : OTHER;
      if (pid === 0) throw new RunError('xdotool', 1, 'window has no pid associated with it');
      return `${pid}\n`;
    };
    const d = createLinuxScreenDriver({
      logger,
      env,
      stateDir: tmpdir(),
      deps: {
        buses: { session: async () => bus, address: async () => bus },
        sleep: async () => undefined,
        humanDelay: async () => undefined,
        programOf: (pid) => (pid === PATCH ? '/tmp/.mount_Patch1/patch' : '/usr/bin/gedit'),
        run: async (_cmd, args) => {
          const stdout = answer(args) ?? '';
          if (stdout === '') {
            if (args[0] === 'mousemove') at = Number(args[1]);
            did.push(args.join(' '));
          }
          return { stdout, stdoutBytes: Buffer.from(stdout), stderr: '' };
        },
      },
    });
    return { d, did };
  }
  const X11 = { DISPLAY: ':0' };
  const pressed = (did: string[]) => did.filter((s) => !s.startsWith('mousemove'));

  it.each(KINDS)('X11 keeps %s off the Patch app unless it was allowed', async (name, run) => {
    const unasked = linux(X11);
    await expect(run(unasked.d, guard(false))).rejects.toThrow(ScreenPatchError);
    expect(pressed(unasked.did)).toEqual([]);
    const allowed = linux(X11);
    const went = run(allowed.d, guard(true));
    if (name === 'a control') await expect(went).rejects.toThrow('no such control');
    else await went;
    expect(pressed(allowed.did).length).toBeGreaterThan(0);
  });

  it('X11 sends input to any other app, and to a window that does not say whose it is', async () => {
    for (const keyboard of [OTHER, 0]) {
      const { d, did } = linux(X11, { patchFrom: 1000, keyboard });
      await d.pointer(DRAG, guard(false));
      await d.keys(['Enter'], guard(false));
      expect(did.slice(-2)).toEqual(['mouseup 1', 'key -- Return']);
      expect(await d.reachesPatch('keyboard')).toBe(false);
    }
  });

  it('X11 drops what it drags back where it was when the end is on Patch', async () => {
    const { d, did } = linux(X11, { patchFrom: 80 });
    await expect(d.pointer(DRAG, guard(false))).rejects.toThrow(ScreenPatchError);
    expect(did.slice(-2)).toEqual(['mousemove 10 10', 'mouseup 1']);
  });

  it('X11 knows a click it refused when that is asked for again, until one goes through', async () => {
    const { d } = linux(X11);
    const aim = { pointer: CLICK };
    expect(await d.reachesPatch(aim)).toBe(false);
    await expect(d.pointer(CLICK, guard(false))).rejects.toThrow(ScreenPatchError);
    expect(await d.reachesPatch(aim)).toBe(true);
    expect(await d.reachesPatch({ pointer: { ...CLICK, x: 11 } })).toBe(false);
    await d.pointer(CLICK, guard(true));
    expect(await d.reachesPatch(aim)).toBe(false);
  });

  it('knows a control and the keyboard before the call, and on Wayland the control alone', async () => {
    const control = { ref: ':1.5/x' };
    const x11 = linux(X11).d;
    expect(await x11.reachesPatch(control)).toBe(true);
    expect(await x11.reachesPatch('keyboard')).toBe(true);
    const wayland = linux({ WAYLAND_DISPLAY: 'wayland-0' }).d;
    expect(await wayland.reachesPatch(control)).toBe(true);
    expect(await wayland.reachesPatch('keyboard')).toBe(false);
    expect(await wayland.reachesPatch({ pointer: CLICK })).toBe(false);
    await expect(wayland.act(control.ref, 'press', undefined, guard(false))).rejects.toThrow(
      ScreenPatchError,
    );
  });

  it.each([
    ['/tmp/.mount_PatchAbc/patch', true],
    ['/w/packages/desktop/node_modules/electron/dist/electron', true],
    ['/usr/lib/electron/electron', false],
    ['/usr/bin/dispatch', false],
    ['', false],
  ])('the program "%s" is the Patch app: %s', (program, is) =>
    expect(isPatchProgram(program)).toBe(is),
  );
});
