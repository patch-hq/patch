// Screen control's gate and actions (spec/02 § Screen control, spec/06 § Screen tools).

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { ScreenMode } from '@patch/wire';
import type { ScreenDriver, ScreenProbe } from '../src/screen/driver.js';
import { ScreenBlockedError, ScreenUnavailableError } from '../src/screen/driver.js';
import {
  IDLE_FOR_MS,
  SCREEN_CONTROL_TOOL,
  ScreenDeniedError,
  ScreenDisabledError,
  ScreenService,
  ScreenStoppedError,
  ScreenUserDrivingError,
} from '../src/screen/service.js';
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
    lastInputAt: async () => lastInput,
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
  answer?: { approve: boolean; sessionAllow?: boolean; denyMessage?: string };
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
      return opts.answer ?? { approve: true };
    },
    ...(opts.now ? { now: opts.now } : {}),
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
      answer: { approve: false },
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
      answer: { approve: true, sessionAllow: true },
    });
    await svc.look('c1', {});
    expect(mode()).toBe('enabled');
  });

  it('Deny fails the call with the user’s words when given', async () => {
    const { svc } = service({
      driver: fakeDriver().driver,
      answer: { approve: false, denyMessage: 'not now' },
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

  /**
   * A driver at real typing cadence: each event takes `postMs` to post and is dated by the
   * platform while it posts; `gapMs` passes between events. `person` is called after each event
   * and may report a person's input in the gap.
   */
  function cadenceDriver(
    clock: { now: number },
    opts: { postMs: number; gapMs: number; person?: (i: number) => number | undefined },
  ) {
    const d = fakeDriver();
    d.setLastInput(0);
    d.driver.type = async (text, guard) => {
      let i = 0;
      for (const ch of text) {
        await guard.input(async () => {
          clock.now += opts.postMs / 2;
          d.setLastInput(clock.now); // the platform dates our event mid-post
          clock.now += opts.postMs / 2;
          d.calls.push(`char ${ch}`);
        });
        const at = opts.person?.(i);
        clock.now += opts.gapMs;
        if (at !== undefined) d.setLastInput(at);
        i += 1;
      }
    };
    return d;
  }

  it('stops part-way when a person presses a key between two of ours, at typing speed', async () => {
    const clock = { now: 1_000_000 };
    // 20ms between characters; the person's key lands 8ms after our "b" finished posting.
    const d = cadenceDriver(clock, {
      postMs: 4,
      gapMs: 20,
      person: (i) => (i === 1 ? clock.now + 8 : undefined),
    });
    const { svc } = service({ driver: d.driver, mode: 'enabled', now: () => clock.now });
    await expect(svc.type('c1', 'abcdef')).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(d.calls).toEqual(['char a', 'char b']);
  });

  it('does not mistake its own events for a person, at typing speed', async () => {
    const clock = { now: 1_000_000 };
    const d = cadenceDriver(clock, { postMs: 4, gapMs: 20 });
    const { svc } = service({ driver: d.driver, mode: 'enabled', now: () => clock.now });
    await svc.type('c1', 'hello world');
    expect(d.calls.filter((c) => c.startsWith('char'))).toHaveLength(11);
  });

  it("a takeover spends the chat's approval: under Ask when in use the next call asks", async () => {
    const clock = { now: 1_000_000 };
    const d = cadenceDriver(clock, {
      postMs: 4,
      gapMs: 20,
      person: (i) => (i === 0 ? clock.now + 8 : undefined),
    });
    const s = service({
      driver: d.driver,
      mode: 'ask-when-in-use',
      now: () => clock.now,
      answer: { approve: true },
    });
    // Idle at first: the first call goes straight through, and the person takes over.
    await expect(s.svc.type('c1', 'ab')).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(s.asked).toHaveLength(0);
    // The computer is now in use, so the same chat is asked before acting again.
    await expect(s.svc.keys('c1', ['Enter'])).resolves.toEqual({});
    expect(s.asked).toHaveLength(1);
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
  it('Stop fails every running action, in every chat', async () => {
    const releases: Array<() => void> = [];
    const d = fakeDriver();
    d.driver.keys = async (_keys, guard) => {
      await new Promise<void>((r) => releases.push(r));
      await guard.step();
    };
    const { svc } = service({ driver: d.driver, mode: 'enabled' });
    const one = svc.keys('c1', ['a']);
    const two = svc.keys('c2', ['b']);
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(svc.stop()).toBe(true);
    for (const r of releases) r();
    await expect(one).rejects.toBeInstanceOf(ScreenStoppedError);
    await expect(two).rejects.toBeInstanceOf(ScreenStoppedError);
  });

  it('Stop pressed while the approval card is up: approving afterwards does not act', async () => {
    let approve!: (v: { approve: boolean }) => void;
    const d = fakeDriver();
    let mode: ScreenMode = 'ask';
    const svc = new ScreenService({
      driver: d.driver,
      logger,
      hostName: () => 'Studio Mac',
      mode: () => mode,
      setMode: (m) => (mode = m),
      experimental: () => true,
      askPermission: () => new Promise((r) => (approve = r)),
    });
    const pressing = svc.keys('c1', ['Enter']);
    await vi.waitFor(() => expect(approve).toBeDefined());
    svc.stop();
    approve({ approve: true });
    await expect(pressing).rejects.toBeInstanceOf(ScreenStoppedError);
    expect(d.calls).toEqual([]);
  });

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
    await expect(pressing).rejects.toBeInstanceOf(ScreenStoppedError);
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
    expect(s).toMatchObject({ active: true, actionLabel: 'Waiting for Accessibility' });
    await new Promise((r) => setTimeout(r, 30));
    probe = { reach: 'full', apps: [] };
    await expect(looking).resolves.toMatchObject({ app: 'Finder' });
    expect(d.calls.filter((c) => c.startsWith('request'))).toEqual(['request accessibility']);
    expect((await svc.status()).active).toBe(false);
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
    expect((await svc.status()).active).toBe(false);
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
