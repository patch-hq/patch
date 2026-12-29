import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { createLinuxScreenDriver } from '../src/screen/linux/index.js';
import { parseChord, xdotoolChord } from '../src/screen/linux/keys.js';
import { scaleToFit } from '../src/screen/linux/geometry.js';
import { ScreenBlockedError, type InputGuard } from '../src/screen/driver.js';
import {
  BusError,
  RunError,
  type BusCall,
  type BusConn,
  type BusFactory,
  type LinuxDeps,
  type Run,
} from '../src/screen/linux/types.js';

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;
const guardInput = vi.fn(async (post: () => Promise<unknown>) => post());
const guard: InputGuard = {
  patch: false,
  step: vi.fn(async () => undefined),
  input: guardInput as InputGuard['input'],
  release: (async (post: () => Promise<unknown>) => post()) as InputGuard['release'],
};

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

type Handler = (c: BusCall) => unknown[] | Promise<unknown[]>;
function fakeBus(
  handler: Handler,
  name = ':1.9',
): BusConn & { calls: BusCall[]; emit: (path: string, body: unknown[]) => void } {
  const calls: BusCall[] = [];
  const subs: { path?: string; cb: (b: unknown[], p: string) => void }[] = [];
  return {
    uniqueName: name,
    calls,
    async call(c) {
      calls.push(c);
      return handler(c);
    },
    async subscribe(rule, cb) {
      subs.push({ ...(rule.path ? { path: rule.path } : {}), cb });
      return () => undefined;
    },
    close: vi.fn(),
    emit(path, body) {
      for (const s of subs) if (!s.path || s.path === path) s.cb(body, path);
    },
  };
}

function deps(over: Partial<LinuxDeps>): Partial<LinuxDeps> {
  return {
    now: () => 1_000_000,
    programOf: () => undefined,
    sleep: async () => undefined,
    humanDelay: async () => undefined,
    ...over,
  };
}

const ok = (stdout = ''): { stdout: string; stdoutBytes: Buffer; stderr: string } => ({
  stdout,
  stdoutBytes: Buffer.from(stdout),
  stderr: '',
});

describe('headless', () => {
  it('reports none with a plain reason and touches nothing', async () => {
    const run = vi.fn() as unknown as Run;
    const d = createLinuxScreenDriver({ logger, env: {}, stateDir: tmpdir(), deps: deps({ run }) });
    const p = await d.probe();
    expect(p.reach).toBe('none');
    expect(p.reason).toMatch(/No desktop session/);
    expect(run).not.toHaveBeenCalled();
    await expect(d.look({ maxChars: 10 })).rejects.toMatchObject({ code: 'screen_unavailable' });
  });
});

describe('X11', () => {
  it('missing xdotool is blocked: package', async () => {
    const run: Run = async (cmd) => {
      throw new RunError(cmd, 'ENOENT', '');
    };
    const buses: BusFactory = {
      session: async () => fakeBus(() => []),
      address: async () => fakeBus(() => []),
    };
    const d = createLinuxScreenDriver({
      logger,
      env: { DISPLAY: ':0' },
      stateDir: tmpdir(),
      deps: deps({ run, buses }),
    });
    const p = await d.probe();
    expect(p.blocked).toMatchObject({ permission: 'package', label: 'xdotool (package)' });
    expect(p.reach).toBe('none');
  });

  it('unreachable AT-SPI bus is blocked: atspi', async () => {
    const run: Run = async (cmd, args) => {
      if (cmd === 'xdotool' && args[0] === 'getdisplaygeometry') return ok('1920 1080\n');
      return ok('XTEST\n');
    };
    const buses: BusFactory = {
      session: async () => {
        throw new Error('no bus');
      },
      address: async () => fakeBus(() => []),
    };
    const d = createLinuxScreenDriver({
      logger,
      env: { DISPLAY: ':0' },
      stateDir: tmpdir(),
      deps: deps({ run, buses }),
    });
    const p = await d.probe();
    expect(p.blocked).toEqual({
      permission: 'atspi',
      label: 'Accessibility (AT-SPI)',
      canOpenSettings: false,
    });
  });

  it('maps key chords and passes args as an array', async () => {
    expect(xdotoolChord(parseChord('Meta+c'))).toBe('super+c');
    expect(xdotoolChord(parseChord('Control+Shift+Enter'))).toBe('ctrl+shift+Return');
    expect(xdotoolChord(parseChord('Alt+F4'))).toBe('alt+F4');
    expect(xdotoolChord(parseChord('Escape'))).toBe('Escape');
    expect(() => parseChord('Hyper+x')).toThrow(/unknown modifier/);
    const calls: string[][] = [];
    const run: Run = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return ok();
    };
    const d = createLinuxScreenDriver({
      logger,
      env: { DISPLAY: ':0' },
      stateDir: tmpdir(),
      deps: deps({ run }),
    });
    await d.keys(['Meta+c', 'Enter'], guard);
    expect(calls.filter(([, what]) => what === 'key')).toEqual([
      ['xdotool', 'key', '--', 'super+c'],
      ['xdotool', 'key', '--', 'Return'],
    ]);
    expect(guardInput).toHaveBeenCalled();
  });

  it('scales screenshots to maxSide', async () => {
    expect(scaleToFit(3840, 2160, 1600)).toEqual({ width: 1600, height: 900 });
    expect(scaleToFit(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(scaleToFit(1080, 1920, 1600)).toEqual({ width: 900, height: 1600 });
    const run: Run = async (cmd, args) => {
      if (cmd === 'xdotool') return ok('3840 2160\n');
      expect(args).toContain('1600x900!');
      return { stdout: '', stdoutBytes: png(1600, 900), stderr: '' };
    };
    const d = createLinuxScreenDriver({
      logger,
      env: { DISPLAY: ':0' },
      stateDir: tmpdir(),
      deps: deps({ run }),
    });
    const s = await d.screenshot(1600);
    expect(s).toMatchObject({ width: 1600, height: 900, screenWidth: 3840, screenHeight: 2160 });
  });
});

describe('Wayland portal', () => {
  function portalBus() {
    const bus = fakeBus((c) => {
      if (c.member === 'AddMatch') return [];
      return [];
    });
    return bus;
  }

  it('a status check never asks; the first input asks once, and is blocked until accepted', async () => {
    const atspi = fakeBus((c) => {
      if (c.member === 'GetChildren') return [[]];
      return [{ signature: 'b', value: true }];
    });
    const session = portalBus();
    const sessionFactory = vi.fn(async () => {
      // the a11y lookup uses session too
      return session;
    });
    session.call = async (c) => {
      session.calls.push(c);
      if (c.destination === 'org.a11y.Bus') {
        if (c.member === 'GetAddress') return ['unix:path=/x'];
        return [{ signature: 'b', value: true }];
      }
      return [];
    };
    const buses: BusFactory = { session: sessionFactory, address: async () => atspi };
    const d = createLinuxScreenDriver({
      logger,
      env: { WAYLAND_DISPLAY: 'wayland-0' },
      stateDir: tmpdir(),
      deps: deps({ buses }),
    });
    const creates = () => session.calls.filter((c) => c.member === 'CreateSession');
    const a = await d.probe();
    await d.probe();
    // The accessibility tree works without the portal; nothing has asked the person yet.
    expect(a.reach).toBe('controls');
    expect(a.blocked).toMatchObject({
      permission: 'portal',
      label: 'Screen control permission',
      canOpenSettings: false,
    });
    expect(creates()).toHaveLength(0);
    await expect(d.keys(['Enter'], guard)).rejects.toBeInstanceOf(ScreenBlockedError);
    await expect(d.keys(['Enter'], guard)).rejects.toBeInstanceOf(ScreenBlockedError);
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    expect((await d.probe()).reason).toMatch(/Waiting for permission/);
  });

  it('a prompt nobody answers is closed after 10 minutes, and the next input asks again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const atspi = fakeBus((c) =>
        c.member === 'GetChildren' ? [[]] : [{ signature: 'b', value: true }],
      );
      const session = portalBus();
      session.call = async (c) => {
        session.calls.push(c);
        if (c.destination === 'org.a11y.Bus')
          return c.member === 'GetAddress' ? ['unix:path=/x'] : [{ signature: 'b', value: true }];
        return []; // the portal never answers
      };
      const d = createLinuxScreenDriver({
        logger,
        env: { WAYLAND_DISPLAY: 'wayland-0' },
        stateDir: tmpdir(),
        deps: deps({ buses: { session: async () => session, address: async () => atspi } }),
      });
      const creates = () => session.calls.filter((c) => c.member === 'CreateSession');
      await expect(d.keys(['Enter'], guard)).rejects.toBeInstanceOf(ScreenBlockedError);
      await vi.waitFor(() => expect(creates()).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
      expect((await d.probe()).reason).not.toMatch(/Waiting for permission/);
      await expect(d.keys(['Enter'], guard)).rejects.toBeInstanceOf(ScreenBlockedError);
      await vi.waitFor(() => expect(creates()).toHaveLength(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists the restore token with mode 600', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-portal-'));
    try {
      const atspi = fakeBus((c) =>
        c.member === 'GetChildren' ? [[]] : [{ signature: 'b', value: true }],
      );
      const session = fakeBus(() => []);
      session.call = async (c) => {
        session.calls.push(c);
        if (c.destination === 'org.a11y.Bus')
          return c.member === 'GetAddress' ? ['unix:path=/x'] : [{ signature: 'b', value: true }];
        if (c.destination === 'org.freedesktop.portal.Desktop') {
          const tok = (c.body?.at(-1) as { handle_token: { value: string } }).handle_token.value;
          const path = `/org/freedesktop/portal/desktop/request/1_9/${tok}`;
          const results: Record<string, unknown> =
            c.member === 'CreateSession'
              ? {
                  session_handle: {
                    signature: 's',
                    value: '/org/freedesktop/portal/desktop/session/1_9/s',
                  },
                }
              : c.member === 'Start'
                ? {
                    restore_token: { signature: 's', value: 'tok-123' },
                    streams: {
                      signature: 'a(ua{sv})',
                      value: [[42, { size: { signature: '(ii)', value: [1920, 1080] } }]],
                    },
                  }
                : {};
          setTimeout(() => session.emit(path, [0, results]), 0);
        }
        return [];
      };
      const d = createLinuxScreenDriver({
        logger,
        env: { WAYLAND_DISPLAY: 'wayland-0' },
        stateDir: dir,
        deps: deps({ buses: { session: async () => session, address: async () => atspi } }),
      });
      expect((await d.probe()).reach).toBe('controls');
      await expect(d.keys(['Enter'], guard)).rejects.toBeInstanceOf(ScreenBlockedError);
      await vi.waitFor(async () => {
        const p = await d.probe();
        expect(p.reach).toBe('full');
      });
      const file = join(dir, 'screen-portal-token');
      expect(readFileSync(file, 'utf8').trim()).toBe('tok-123');
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('AT-SPI look', () => {
  // Tree: registry root → app "Calc" → frame → [password entry, push button, long label]
  const A = ':1.5';
  const p = (n: string) => `/org/a11y/atspi/accessible/${n}`;
  const nodes: Record<
    string,
    {
      role: number;
      roleName: string;
      name: string;
      kids: string[];
      ifaces: string[];
      states: number[];
      text?: string;
    }
  > = {
    app: {
      role: 75,
      roleName: 'application',
      name: 'Calc',
      kids: ['frame'],
      ifaces: [],
      states: [0, 0],
    },
    frame: {
      role: 23,
      roleName: 'frame',
      name: 'Main',
      kids: ['pw', 'btn', 'lbl'],
      ifaces: [],
      states: [(1 << 1) | ((1 << (25 - 0)) & 0), 1 << (25 - 32 + 32)],
    },
    pw: {
      role: 40,
      roleName: 'password text',
      name: 'Password',
      kids: [],
      ifaces: ['org.a11y.atspi.Text'],
      states: [1 << 8, 1 << (25 - 32 + 32)],
      text: 'hunter2',
    },
    btn: {
      role: 43,
      roleName: 'push button',
      name: 'Seven',
      kids: [],
      ifaces: ['org.a11y.atspi.Action'],
      states: [1 << 8, 0],
    },
    lbl: {
      role: 29,
      roleName: 'label',
      name: 'x'.repeat(200),
      kids: [],
      ifaces: [],
      states: [1 << 8, 0],
    },
  };
  // bit helpers: state n lives in word n>>5, bit n&31; SHOWING=25 → word 0 bit 25, ENABLED=8
  const SHOW = 1 << 25;
  const EN = 1 << 8;
  nodes.frame!.states = [SHOW | EN | 2, 0]; // ACTIVE=1
  nodes.pw!.states = [SHOW | EN, 0];
  nodes.btn!.states = [SHOW | EN, 0];
  nodes.lbl!.states = [SHOW | EN, 0];
  nodes.app!.states = [SHOW, 0];

  function tree(): BusFactory {
    const session = fakeBus((c) =>
      c.member === 'GetAddress' ? ['unix:path=/x'] : [{ signature: 'b', value: true }],
    );
    const bus = fakeBus((c) => {
      if (c.destination === 'org.freedesktop.DBus') return [1234];
      if (c.destination === 'org.a11y.atspi.Registry')
        return c.member === 'GetChildren' ? [[[A, p('app')]]] : [1];
      const id = c.path.split('/').pop() as string;
      const n = nodes[id];
      if (!n) throw new BusError('org.freedesktop.DBus.Error.UnknownObject', c.path);
      switch (`${c.iface}.${c.member}`) {
        case 'org.a11y.atspi.Accessible.GetRole':
          return [n.role];
        case 'org.a11y.atspi.Accessible.GetRoleName':
          return [n.roleName];
        case 'org.a11y.atspi.Accessible.GetState':
          return [n.states];
        case 'org.a11y.atspi.Accessible.GetInterfaces':
          return [n.ifaces];
        case 'org.a11y.atspi.Accessible.GetChildren':
          return [n.kids.map((k) => [A, p(k)])];
        case 'org.freedesktop.DBus.Properties.Get': {
          const [i, prop] = c.body as string[];
          if (prop === 'Name') return [{ signature: 's', value: n.name }];
          if (prop === 'CharacterCount') return [{ signature: 'i', value: (n.text ?? '').length }];
          throw new BusError('org.freedesktop.DBus.Error.UnknownProperty', `${i}.${prop}`);
        }
        case 'org.a11y.atspi.Text.GetText':
          return [n.text ?? ''];
        default:
          throw new BusError('org.freedesktop.DBus.Error.UnknownMethod', `${c.iface}.${c.member}`);
      }
    });
    return { session: async () => session, address: async () => bus };
  }

  const mk = () =>
    createLinuxScreenDriver({
      logger,
      env: { DISPLAY: ':0' },
      stateDir: tmpdir(),
      deps: deps({ buses: tree() }),
    });

  it('lists refs and depth, redacts secure text', async () => {
    const look = await mk().look({ maxChars: 50_000 });
    expect(look.app).toBe('Calc');
    expect(look.truncated).toBe(false);
    const byName = Object.fromEntries(look.elements.map((e) => [e.name, e]));
    expect(look.elements[0]).toMatchObject({ role: 'frame', depth: 0, ref: `${A}${p('frame')}` });
    expect(byName.Seven).toMatchObject({ role: 'push-button', depth: 1, enabled: true });
    expect(byName.Password?.value).toBe('[redacted]');
    expect(JSON.stringify(look)).not.toContain('hunter2');
  });

  it('cuts at maxChars with truncated', async () => {
    const look = await mk().look({ maxChars: 200 });
    expect(look.truncated).toBe(true);
    expect(look.elements.length).toBeLessThan(4);
  });

  it('a gone ref is ref_not_found', async () => {
    await expect(mk().act(`${A}${p('gone')}`, 'press', undefined, guard)).rejects.toMatchObject({
      code: 'ref_not_found',
    });
  });

  it('probe lists apps with window counts and the active one', async () => {
    const run: Run = async (cmd, args) =>
      cmd === 'xdotool' && args[0] === 'getdisplaygeometry' ? ok('800 600\n') : ok('XTEST\n');
    const d = createLinuxScreenDriver({
      logger,
      env: { DISPLAY: ':0' },
      stateDir: tmpdir(),
      deps: deps({ buses: tree(), run }),
    });
    const pr = await d.probe();
    expect(pr.reach).toBe('full');
    expect(pr.apps).toEqual([{ name: 'Calc', pid: 1234, windows: 1, front: true }]);
  });
});
