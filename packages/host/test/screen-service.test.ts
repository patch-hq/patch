// Screen control's gate and actions (spec/02 § Screen control, spec/06 § Screen tools).

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { ScreenMode } from '@patch/wire';
import type { ScreenDriver, ScreenProbe } from '../src/screen/driver.js';
import { ScreenBlockedError, ScreenUnavailableError } from '../src/screen/driver.js';
import {
  ScreenDeniedError,
  ScreenDisabledError,
  ScreenStoppedError,
} from '../src/screen/errors.js';
import { IDLE_FOR_MS, SCREEN_CONTROL_TOOL, ScreenService } from '../src/screen/service.js';
import { realClock } from '../src/screen/session.js';
import { parseChord } from '../src/screen/darwin.js';
import { plainSocketAddress } from '../src/screen/linux/dbus.js';

const logger = pino({ level: 'silent' });

function fakeDriver(over: Partial<ScreenDriver> & { probeValue?: ScreenProbe } = {}) {
  const calls: string[] = [];
  let lastInput: number | undefined = 0;
  const driver: ScreenDriver = {
    probe: async () =>
      over.probeValue ?? {
        reach: 'full',
        apps: [{ name: 'Finder', pid: 1, windows: 1, front: true }],
      },
    open: async () => void calls.push('open'),
    look: async () => ({ app: 'Finder', elements: [], truncated: false }),
    act: async (ref) => ({ ref, role: 'AXButton', depth: 0 }),
    reachesPatch: async () => false,
    screenshot: async () => ({
      png: Buffer.from('png'),
      width: 800,
      height: 500,
      screenWidth: 1600,
      screenHeight: 1000,
    }),
    pointer: async (req, guard) => {
      await guard.input(async () => void calls.push(`pointer ${req.action} ${req.x},${req.y}`));
    },
    keys: async (keys, guard) => {
      for (const k of keys) await guard.input(async () => void calls.push(`key ${k}`));
    },
    type: async (text, guard) => {
      for (const ch of text) await guard.input(async () => void calls.push(`char ${ch}`));
    },
    personLastSeenAt: async () => lastInput,
    showSession: async () => undefined,
    onPerson: () => undefined,
    openPermissionSettings: async () => void calls.push('settings'),
    requestPermission: async (p) => void calls.push(`request ${p}`),
    forget: () => void calls.push('forget'),
    close: () => undefined,
    ...over,
  };
  return { driver, calls, setLastInput: (t: number | undefined) => (lastInput = t) };
}

function service(opts: {
  driver: ScreenDriver;
  mode?: ScreenMode;
  experimental?: boolean;
  answer?: { approve: boolean; by: 'user'; sessionAllow?: boolean; denyMessage?: string };
  now?: () => number;
  permissionWaitMs?: number;
}) {
  let mode: ScreenMode = opts.mode ?? 'ask';
  const asked: string[] = [];
  const svc = new ScreenService({
    driver: opts.driver,
    logger,
    hostName: () => 'Studio Mac',
    mode: () => mode,
    setMode: (m) => (mode = m),
    experimental: () => opts.experimental ?? true,
    askPermission: async (_chatId, tool, description) => {
      asked.push(`${tool}: ${description}`);
      return opts.answer ?? { approve: true, by: 'user' };
    },
    chatName: (id) => `Chat ${id}`,
    sessionChanged: () => undefined,
    stopped: new Set(),
    mayInput: () => undefined,
    ...(opts.now ? { clock: { now: opts.now, after: realClock.after } } : {}),
    ...(opts.permissionWaitMs !== undefined ? { permissionWaitMs: opts.permissionWaitMs } : {}),
    permissionPollMs: 5,
  });
  return { svc, asked, mode: () => mode };
}

describe('ScreenService gate', () => {
  it('asks, even when Fully enabled, while Computer use is off for the account', async () => {
    const { svc, asked } = service({
      driver: fakeDriver().driver,
      mode: 'enabled',
      experimental: false,
    });
    await svc.look('c1', {});
    expect(asked).toHaveLength(1);
    // Approved once, the chat carries on without asking again.
    await svc.look('c1', {});
    expect(asked).toHaveLength(1);
  });

  it('refuses without asking when Computer use is off and the card is denied', async () => {
    const { svc } = service({
      driver: fakeDriver().driver,
      experimental: false,
      answer: { approve: false, by: 'user' },
    });
    await expect(svc.look('c1', {})).rejects.toBeInstanceOf(ScreenDeniedError);
  });

  it('refuses every call when Disabled', async () => {
    const { svc, asked } = service({ driver: fakeDriver().driver, mode: 'disabled' });
    await expect(svc.look('c1', {})).rejects.toBeInstanceOf(ScreenDisabledError);
    expect(asked).toEqual([]);
  });

  it('acts without asking when Fully enabled', async () => {
    const { svc, asked } = service({ driver: fakeDriver().driver, mode: 'enabled' });
    await svc.look('c1', {});
    expect(asked).toEqual([]);
  });

  it('Always ask asks once per chat, and Approve covers the rest of that chat', async () => {
    const { svc, asked } = service({ driver: fakeDriver().driver, mode: 'ask' });
    await svc.look('c1', {});
    await svc.look('c1', {});
    svc.session.chatRested('c1');
    await svc.look('c2', {});
    expect(asked).toEqual([
      `${SCREEN_CONTROL_TOOL}: Use the apps, screen, mouse and keyboard on Studio Mac.`,
      `${SCREEN_CONTROL_TOOL}: Use the apps, screen, mouse and keyboard on Studio Mac.`,
    ]);
  });

  it('Always allow on the host sets it to Fully enabled', async () => {
    const { svc, mode } = service({
      driver: fakeDriver().driver,
      mode: 'ask',
      answer: { approve: true, by: 'user', sessionAllow: true },
    });
    await svc.look('c1', {});
    expect(mode()).toBe('enabled');
  });

  it('Deny fails the call with the user’s words when given', async () => {
    const { svc } = service({
      driver: fakeDriver().driver,
      answer: { approve: false, by: 'user', denyMessage: 'not now' },
    });
    await expect(svc.look('c1', {})).rejects.toThrow(new ScreenDeniedError('not now'));
  });

  it('Ask when in use acts without asking once nobody has touched it for 2 minutes', async () => {
    let now = 10 * IDLE_FOR_MS;
    const d = fakeDriver();
    d.setLastInput(now - IDLE_FOR_MS - 1);
    const { svc, asked } = service({ driver: d.driver, mode: 'ask-when-in-use', now: () => now });
    await svc.look('c1', {});
    expect(asked).toEqual([]);
    // A person types: the next chat is asked, and told why.
    svc.session.chatRested('c1');
    d.setLastInput(now - 1000);
    now += 10;
    await svc.look('c2', {});
    expect(asked).toEqual([
      `${SCREEN_CONTROL_TOOL}: Use the apps, screen, mouse and keyboard on Studio Mac. Someone is using it right now.`,
    ]);
    svc.close();
  });

  it('Ask when in use asks when the platform cannot tell whether it is in use', async () => {
    const d = fakeDriver();
    d.setLastInput(undefined);
    const { svc, asked } = service({ driver: d.driver, mode: 'ask-when-in-use' });
    await svc.look('c1', {});
    expect(asked).toHaveLength(1);
    svc.close();
  });

  it('turning a host down takes back what a chat was given', async () => {
    const { svc, asked } = service({ driver: fakeDriver().driver, mode: 'ask' });
    await svc.look('c1', {});
    svc.setMode('ask');
    await svc.look('c1', {});
    expect(asked).toHaveLength(2);
  });
});

describe('ScreenService reach', () => {
  it('fails pixel tools at controls reach, naming the reason, but lets the tree through', async () => {
    const { driver } = fakeDriver({
      probeValue: { reach: 'controls', reason: 'No display attached', apps: [] },
    });
    const { svc } = service({ driver, mode: 'enabled' });
    await expect(svc.screenshot('c1')).rejects.toThrow(ScreenUnavailableError);
    await expect(svc.screenshot('c1')).rejects.toThrow(/No display attached/);
    await expect(svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
  });

  it('fails at once with a permission there is no system prompt for', async () => {
    const { driver } = fakeDriver({
      probeValue: {
        reach: 'none',
        blocked: { permission: 'package', label: 'xdotool (package)', canOpenSettings: false },
        apps: [],
      },
    });
    const { svc } = service({ driver, mode: 'enabled' });
    await expect(svc.look('c1', {})).rejects.toBeInstanceOf(ScreenBlockedError);
  });

  it('fails every tool with no desktop session', async () => {
    const { driver } = fakeDriver({
      probeValue: { reach: 'none', reason: 'no desktop session', apps: [] },
    });
    const { svc } = service({ driver, mode: 'enabled' });
    await expect(svc.type('c1', 'hi')).rejects.toThrow(/no desktop session/);
  });
});

describe('ScreenService actions', () => {
  it('maps screenshot coordinates back to the screen', async () => {
    const d = fakeDriver();
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    await svc.screenshot('c1');
    await svc.mouse('c1', { action: 'click', x: 100, y: 50 });
    expect(d.calls).toContain('pointer click 200,100');
  });

  it('needs a screenshot first, and refuses a point outside it', async () => {
    const { svc } = service({ driver: fakeDriver().driver, mode: 'enabled' });
    await expect(svc.mouse('c1', { action: 'click', x: 1, y: 1 })).rejects.toThrow(
      /screenshot first/,
    );
    await svc.screenshot('c1');
    await expect(svc.mouse('c1', { action: 'click', x: 900, y: 1 })).rejects.toThrow(
      /inside the last screenshot/,
    );
  });

  it('Stop fails the running action with screen_stopped and shows it as running until then', async () => {
    let release!: () => void;
    const d = fakeDriver();
    d.driver.keys = async (_keys, guard) => {
      await new Promise<void>((r) => (release = r));
      await guard.step();
    };
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    const pressing = svc.keys('c1', ['Enter']);
    await vi.waitFor(async () => expect((await svc.status()).active).toBe(true));
    expect(await svc.status()).toMatchObject({ actionLabel: 'Pressing Enter', chatId: 'c1' });
    expect(svc.stop()).toBe(true);
    release();
    await expect(pressing).rejects.toBeInstanceOf(ScreenStoppedError);
    expect((await svc.status()).active).toBe(false);
  });

  it('forgets the last screenshot when the session ends: its coordinates are out of date', async () => {
    const { svc } = service({ driver: fakeDriver().driver, mode: 'enabled' });
    await svc.screenshot('c1');
    await svc.mouse('c1', { action: 'click', x: 1, y: 1 });
    svc.session.chatRested('c1');
    await expect(svc.mouse('c1', { action: 'click', x: 1, y: 1 })).rejects.toThrow(
      /screenshot first/,
    );
  });

  it('open takes exactly one target', async () => {
    const { svc } = service({ driver: fakeDriver().driver, mode: 'enabled' });
    await expect(svc.open('c1', { app: 'a', url: 'b' })).rejects.toThrow(/exactly one/);
    await expect(svc.open('c1', { app: 'Calculator' })).resolves.toMatchObject({
      frontApp: 'Finder',
    });
  });

  it('opens the permission pane only when something blocks', async () => {
    const d = fakeDriver();
    const { svc } = service({ driver: d.driver });
    await expect(svc.openPermissionSettings()).rejects.toThrow(/nothing is blocking/);
  });
});

describe('platform helpers', () => {
  it('parses key chords', () => {
    expect(parseChord('Meta+Shift+k')).toEqual({ key: 'k', modifiers: ['Meta', 'Shift'] });
    expect(parseChord('Enter')).toEqual({ key: 'Enter', modifiers: [] });
    expect(parseChord('Control++')).toEqual({ key: '+', modifiers: ['Control'] });
  });

  it('rewrites D-Bus unix addresses to plain Node sockets', () => {
    expect(plainSocketAddress('unix:path=/run/user/1000/bus')).toBe(
      'unix:socket=/run/user/1000/bus',
    );
    expect(plainSocketAddress('unix:abstract=/tmp/dbus-x,guid=1')).toBe(
      'unix:socket=\u0000/tmp/dbus-x',
    );
    expect(plainSocketAddress('tcp:host=localhost,port=1')).toBe('tcp:host=localhost,port=1');
  });
});

describe('Stop and Disabled reach everything', () => {
  it('switching to Disabled stops what is running', async () => {
    let release!: () => void;
    const d = fakeDriver();
    d.driver.keys = async (_keys, guard) => {
      await new Promise<void>((r) => (release = r));
      await guard.step();
    };
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    const pressing = svc.keys('c1', ['Enter']);
    await vi.waitFor(() => expect(release).toBeDefined());
    svc.setMode('disabled');
    release();
    await expect(pressing).rejects.toBeInstanceOf(ScreenDisabledError);
  });

  it('patch_screen_status shares nothing while the feature is off or Disabled', async () => {
    const off = service({ driver: fakeDriver().driver, experimental: false });
    expect(await off.svc.statusFor()).toEqual({
      computerUse: 'off',
      note: expect.stringContaining('asks the user') as unknown,
    });
    const disabled = service({ driver: fakeDriver().driver, mode: 'disabled' });
    expect(await disabled.svc.statusFor()).toEqual({ mode: 'disabled' });
  });
});

describe('ScreenService waiting for a system permission', () => {
  const blocked = (permission: 'accessibility' | 'screen-recording'): ScreenProbe => ({
    reach: permission === 'accessibility' ? 'none' : 'controls',
    apps: [],
    blocked: {
      permission,
      label: permission === 'accessibility' ? 'Accessibility' : 'Screen Recording',
      canOpenSettings: true,
    },
  });

  it("shows the system's prompt once, waits, and carries on when it is allowed", async () => {
    let probe: ScreenProbe = blocked('accessibility');
    const d = fakeDriver({ probe: async () => probe });
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    const looking = svc.look('c1', {});
    await vi.waitFor(() => expect(d.calls).toContain('request accessibility'));
    const s = await svc.status();
    // What it waits on is `blocked`, not an action.
    expect(s).toMatchObject({ active: true, blocked: { permission: 'accessibility' } });
    expect(s.actionLabel).toBeUndefined();
    await new Promise((r) => setTimeout(r, 30));
    probe = { reach: 'full', apps: [] };
    await expect(looking).resolves.toMatchObject({ app: 'Finder' });
    expect(d.calls.filter((c) => c.startsWith('request'))).toEqual(['request accessibility']);
    expect((await svc.status()).actionLabel).toBe('Reading the front app');
  });

  it('restarts the helper while waiting for Screen Recording, which a running one never sees', async () => {
    let probe: ScreenProbe = blocked('screen-recording');
    const d = fakeDriver({ probe: async () => probe });
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    const shot = svc.screenshot('c1');
    await vi.waitFor(() => expect(d.calls).toContain('forget'));
    probe = { reach: 'full', apps: [] };
    await expect(shot).resolves.toMatchObject({ width: 800 });
  });

  it('does not wait for Screen Recording when the action needs only the controls', async () => {
    const d = fakeDriver({ probe: async () => blocked('screen-recording') });
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    await svc.look('c1', {});
    expect(d.calls).not.toContain('request screen-recording');
  });

  it('gives up with the blocked permission when nobody allows it in time', async () => {
    const d = fakeDriver({ probe: async () => blocked('accessibility') });
    const { svc } = service({ driver: d.driver, mode: 'enabled', permissionWaitMs: 30 });
    await expect(svc.look('c1', {})).rejects.toBeInstanceOf(ScreenBlockedError);
    expect((await svc.status()).actionLabel).toBeUndefined();
  });

  it('Stop ends the wait', async () => {
    const d = fakeDriver({ probe: async () => blocked('accessibility') });
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    const looking = svc.look('c1', {});
    await vi.waitFor(() => expect(d.calls).toContain('request accessibility'));
    expect(svc.stop()).toBe(true);
    await expect(looking).rejects.toBeInstanceOf(ScreenStoppedError);
  });
});
