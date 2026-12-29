// The screen session (spec/02 § Screen control — The session, The person comes first): who has the
// computer, who waits, and what each call is told. A fake driver stands in for the platform and a
// manual clock for time, so every timer the spec names is advanced by hand.

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { ScreenProbe } from '../src/screen/driver.js';
import type { PersonAction, ScreenBanner, ScreenDriver } from '../src/screen/driver.js';
import {
  ScreenBusyError,
  ScreenDisabledError,
  ScreenReleasedError,
  ScreenStillDrivingError,
  ScreenStoppedError,
  ScreenUserDrivingError,
} from '../src/screen/errors.js';
import { IDLE_FOR_MS, ScreenService } from '../src/screen/service.js';
import { QUEUE_WAIT_MS, SESSION_IDLE_MS, type Clock } from '../src/screen/session.js';

const logger = pino({ level: 'silent' });

function manualClock(): Clock & { advance(ms: number): void } {
  let now = 1_000_000;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => now,
    after: (ms, fn) => {
      const t = { at: now + ms, fn };
      timers.add(t);
      return () => timers.delete(t);
    },
    advance(ms) {
      const to = now + ms;
      for (;;) {
        const next = [...timers].filter((t) => t.at <= to).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.delete(next);
        now = next.at;
        next.fn();
      }
      now = to;
    },
  };
}

const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

function harness(opts: { probe?: () => ScreenProbe } = {}) {
  const clock = manualClock();
  const shows: Array<ScreenBanner | null> = [];
  const calls: string[] = [];
  const changed: string[] = [];
  let listener: (a: PersonAction) => void = () => undefined;
  /** What `showSession` does for the agent's banner: resolves at once unless a test holds it. */
  let holdAgent: Promise<void> | undefined;
  let failShow: Error | undefined;
  const driver: ScreenDriver = {
    probe: async () =>
      opts.probe?.() ?? {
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
      screenWidth: 800,
      screenHeight: 500,
    }),
    pointer: async (req, guard) => {
      await guard.input(async () => void calls.push(`pointer ${req.action}`));
    },
    keys: async (keys, guard) => {
      for (const k of keys) await guard.input(async () => void calls.push(`key ${k}`));
    },
    type: async (text, guard) => {
      for (const ch of text) await guard.input(async () => void calls.push(`char ${ch}`));
    },
    personLastSeenAt: async () => 0,
    showSession: async (banner) => {
      shows.push(banner);
      if (failShow) throw failShow;
      if (banner?.driver === 'agent') await holdAgent;
    },
    onPerson: (l) => (listener = l),
    openPermissionSettings: async () => undefined,
    requestPermission: async (p) => void calls.push(`request ${p}`),
    forget: () => undefined,
    close: () => undefined,
  };
  const svc = new ScreenService({
    driver,
    logger,
    clock,
    hostName: () => 'Studio Mac',
    mode: () => 'enabled',
    setMode: () => undefined,
    experimental: () => true,
    askPermission: async () => ({ approve: true, by: 'user' }),
    chatName: (id) => `Chat ${id}`,
    sessionChanged: (id) => void changed.push(id),
    stopped: new Set(),
    mayInput: () => undefined,
    permissionPollMs: 5,
  });
  return {
    svc,
    clock,
    driver,
    shows,
    calls,
    changed,
    /** What a person does at the computer, as the driver reports it. */
    person: (a: PersonAction) => listener(a),
    holdAgentBanner: () => {
      const d = deferred();
      holdAgent = d.promise;
      return () => {
        holdAgent = undefined;
        d.resolve();
      };
    },
    failShows: (e: Error | undefined) => (failShow = e),
    view: (chatId = 'c1') => svc.session.viewOf(chatId),
  };
}

type Harness = ReturnType<typeof harness>;

/** An action that pauses between its two key presses, so a test can act in the gap. */
function pauseBetweenKeys(h: Harness) {
  const gap = deferred();
  const reached = deferred();
  h.driver.keys = async (_keys, guard) => {
    await guard.input(async () => void h.calls.push('key 1'));
    reached.resolve();
    await gap.promise;
    await guard.input(async () => void h.calls.push('key 2'));
  };
  return { reached: reached.promise, resume: gap.resolve };
}

/** A hand back is under way until the driver says the person is still. */
async function handBack(h: Harness, chatId = 'c1') {
  const still = h.holdAgentBanner();
  h.svc.session.drive(chatId, 'hand-back');
  return still;
}

describe('the session begins and ends', () => {
  it('begins with the first gated call, shows the banner, and stays between calls', async () => {
    const h = harness();
    expect(h.view()).toBeUndefined();
    await h.svc.look('c1', {});
    expect(h.shows).toEqual([{ driver: 'agent', title: 'Chat c1' }]);
    expect(h.view()).toMatchObject({ driver: 'agent', action: 'Reading the front app' });
    await h.svc.look('c1', {});
    expect(h.shows).toHaveLength(1);
    expect(h.view()).toBeDefined();
  });

  it('patch_screen_status does not begin one', async () => {
    const h = harness();
    await h.svc.statusFor();
    expect(h.view()).toBeUndefined();
    expect(h.shows).toEqual([]);
  });

  it('ends 2 minutes after the last call finished, taking the banner down', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.clock.advance(SESSION_IDLE_MS - 1);
    expect(h.view()).toBeDefined();
    await h.svc.look('c1', {});
    h.clock.advance(SESSION_IDLE_MS - 1);
    expect(h.view()).toBeDefined();
    h.clock.advance(1);
    expect(h.view()).toBeUndefined();
    expect(h.shows.at(-1)).toBeNull();
    expect(h.changed.at(-1)).toBe('c1');
  });

  it('ends when the chat comes to rest', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.chatRested('c1');
    expect(h.view()).toBeUndefined();
    expect(h.shows.at(-1)).toBeNull();
  });

  it('ends before a person is asked about the Patch app, so that answering here is no take over', async () => {
    const h = harness();
    await h.svc.screenshot('c1');
    const click = { action: 'click', x: 1, y: 1 } as const;
    expect(await h.svc.reachesPatch('c1', { pointer: click })).toBe(false);
    expect(h.view()).toBeDefined();
    h.driver.reachesPatch = async () => true;
    expect(await h.svc.reachesPatch('c1', { pointer: click })).toBe(true);
    expect(h.view()).toBeUndefined();
    h.person('input');
    // Its picture still says where the click goes.
    await h.svc.mouse('c1', click, 'patch');
    expect(h.calls).toEqual(['pointer click']);
    expect(h.view()).toBeUndefined();
  });

  it('is kept while it has a take over to tell of, whatever is asked meanwhile', async () => {
    const h = harness();
    h.driver.reachesPatch = async () => true;
    await h.svc.look('c1', {});
    h.person('input');
    await h.svc.reachesPatch('c1', 'keyboard');
    expect(h.view()).toMatchObject({ driver: 'user' });
    (await handBack(h))();
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
    await h.svc.reachesPatch('c1', 'keyboard');
    await expect(h.svc.keys('c1', ['a'], 'patch')).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(h.calls).toEqual([]);
  });

  it('a banner that cannot be drawn fails the call rather than acting unseen', async () => {
    const h = harness();
    h.failShows(new Error('no display to draw on'));
    await expect(h.svc.keys('c1', ['a'])).rejects.toThrow('no display to draw on');
    expect(h.calls).toEqual([]);
  });

  it('a first call that fails before the banner is up leaves no session, so the next chat goes straight in', async () => {
    const h = harness();
    h.failShows(new Error('no display to draw on'));
    await expect(h.svc.keys('c1', ['a'])).rejects.toThrow('no display to draw on');
    expect(h.view()).toBeUndefined();
    h.failShows(undefined);
    await h.svc.look('c2', {});
    expect(h.view('c2')).toBeDefined();
  });

  it('is cleared with the banner when the host is set to Disabled', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.disable();
    expect(h.view()).toBeUndefined();
    expect(h.shows.at(-1)).toBeNull();
  });
});

describe('a call dropped before it opens the session', () => {
  it('does not open one that would idle for 2 minutes', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    const second = h.svc.look('c2', {});
    const dropped = expect(second).rejects.toBeInstanceOf(ScreenReleasedError);
    await new Promise((r) => setTimeout(r, 5));
    // c1's session ends and c2 is let in; c2's turn is aborted before it carries on.
    h.svc.session.chatRested('c1');
    h.svc.session.chatRested('c2');
    await dropped;
    expect(h.view('c2')).toBeUndefined();
    expect(h.shows.filter((b) => b?.title === 'Chat c2')).toEqual([]);
  });
});

describe('a person takes over', () => {
  it('mid-action: the action stops with user_was_driving, and the banner says so', async () => {
    const h = harness();
    const gap = pauseBetweenKeys(h);
    const pressing = h.svc.keys('c1', ['a', 'b']);
    await gap.reached;
    h.person('input');
    expect(h.view()).toMatchObject({ driver: 'user' });
    expect(h.shows.at(-1)).toEqual({ driver: 'user', title: 'Chat c1' });
    gap.resume();
    await expect(pressing).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(h.calls).toEqual(['key 1']);
  });

  it('mid-action: the agent is told once, and calls fail user_driving until the hand back', async () => {
    const h = harness();
    const gap = pauseBetweenKeys(h);
    const first = h.svc.keys('c1', ['a', 'b']);
    await gap.reached;
    h.person('input');
    gap.resume();
    await expect(first).rejects.toBeInstanceOf(ScreenUserDrivingError);
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStillDrivingError);
    (await handBack(h))();
    await expect(h.svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
  });

  it('between actions: the next call fails user_was_driving, and later ones user_driving', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.person('input');
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenUserDrivingError);
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStillDrivingError);
    await expect(h.svc.keys('c1', ['a'])).rejects.toBeInstanceOf(ScreenStillDrivingError);
    expect(h.view()).toMatchObject({ driver: 'user' });
    expect(h.calls).toEqual([]);
  });

  it('Take over in the chat is the same as using the mouse', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c1', 'take-over');
    expect(h.view()).toMatchObject({ driver: 'user' });
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenUserDrivingError);
  });

  it('input while the agent has not yet been shown as still takes control at once', async () => {
    const h = harness();
    const still = h.holdAgentBanner();
    const first = h.svc.look('c1', {});
    await vi.waitFor(() => expect(h.shows).toHaveLength(1));
    h.person('input');
    still();
    await expect(first).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(h.view()).toMatchObject({ driver: 'user' });
  });

  it("spends the chat's approval: told or held first, with no card, and asked only after the hand back", async () => {
    const asked: string[] = [];
    const h = harness();
    // A second service sharing the same fake driver, in Always ask.
    let mode: 'ask' | 'enabled' = 'ask';
    const svc = new ScreenService({
      driver: h.driver,
      logger,
      clock: h.clock,
      hostName: () => 'Studio Mac',
      mode: () => mode,
      setMode: (m) => (mode = m as 'ask' | 'enabled'),
      experimental: () => true,
      askPermission: async (chatId) => {
        asked.push(chatId);
        return { approve: true, by: 'user' };
      },
      chatName: () => 'Chat',
      sessionChanged: () => undefined,
      stopped: new Set(),
      mayInput: () => undefined,
    });
    await svc.look('c1', {});
    await svc.look('c1', {});
    expect(asked).toEqual(['c1']);
    h.person('input');
    // Told straight away, and no card: the person has control.
    await expect(svc.look('c1', {})).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(asked).toEqual(['c1']);
    // Calls until the hand back fail, still with no card.
    await expect(svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStillDrivingError);
    expect(asked).toEqual(['c1']);
    const still = h.holdAgentBanner();
    svc.session.drive('c1', 'hand-back');
    still();
    // Then the approval is asked for again.
    await expect(svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
    expect(asked).toEqual(['c1', 'c1']);
  });
});

describe('Hand back', () => {
  async function takenOver() {
    const h = harness();
    await h.svc.look('c1', {});
    h.person('input');
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenUserDrivingError);
    return h;
  }

  it('stays with the person, and holds calls, until the driver says they are still', async () => {
    const h = await takenOver();
    const still = await handBack(h);
    expect(h.shows.at(-1)).toEqual({ driver: 'agent', title: 'Chat c1' });
    expect(h.view()).toMatchObject({ driver: 'user' });
    let settled = false;
    void h.svc.look('c1', {}).finally(() => (settled = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    still();
    await vi.waitFor(() => expect(settled).toBe(true));
    expect(h.view()).toMatchObject({ driver: 'agent' });
  });

  it('lets the first call after it go ahead if it only reads', async () => {
    const h = await takenOver();
    (await handBack(h))();
    await expect(h.svc.screenshot('c1')).resolves.toMatchObject({ width: 800 });
    // One look is enough: what follows acts normally.
    await expect(h.svc.keys('c1', ['a'])).resolves.toEqual({});
  });

  it('fails the first call after it if that acts, because its refs may be out of date', async () => {
    const h = await takenOver();
    (await handBack(h))();
    await expect(h.svc.keys('c1', ['a'])).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(h.calls).toEqual([]);
    await expect(h.svc.keys('c1', ['a'])).resolves.toEqual({});
  });

  it('after a long take over keeps the session, so the first acting call is still told', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c1', 'take-over');
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenUserDrivingError);
    h.clock.advance(SESSION_IDLE_MS * 3);
    h.person('hand-back');
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
    h.clock.advance(1);
    expect(h.view()).toBeDefined();
    await expect(h.svc.keys('c1', ['a'])).rejects.toBeInstanceOf(ScreenUserDrivingError);
    expect(h.calls).toEqual([]);
  });

  it('is void if the person is still using the computer: they keep control', async () => {
    const h = await takenOver();
    const still = await handBack(h);
    h.person('input');
    still();
    await vi.waitFor(() => expect(h.shows.at(-1)).toEqual({ driver: 'user', title: 'Chat c1' }));
    expect(h.view()).toMatchObject({ driver: 'user' });
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStillDrivingError);
    (await handBack(h))();
    await expect(h.svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
    expect(h.view()).toMatchObject({ driver: 'agent' });
  });

  it('is pressed from the banner as well as the chat', async () => {
    const h = await takenOver();
    const still = h.holdAgentBanner();
    h.person('hand-back');
    still();
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
  });

  it('is ignored while the agent already has control', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    const before = h.shows.length;
    h.svc.session.drive('c1', 'hand-back');
    expect(h.shows).toHaveLength(before);
  });

  it('is never made for a person who pressed Take over, however long it sits', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c1', 'take-over');
    h.clock.advance(IDLE_FOR_MS * 10);
    await new Promise((r) => setTimeout(r, 5));
    expect(h.view()).toMatchObject({ driver: 'user' });
  });

  it('happens by itself 2 minutes after input took over, and the agent must look first', async () => {
    const h = await takenOver();
    h.clock.advance(IDLE_FOR_MS - 1);
    await new Promise((r) => setTimeout(r, 5));
    expect(h.view()).toMatchObject({ driver: 'user' });
    h.clock.advance(1);
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
    await expect(h.svc.keys('c1', ['a'])).rejects.toBeInstanceOf(ScreenUserDrivingError);
    await expect(h.svc.keys('c1', ['a'])).resolves.toEqual({});
  });

  it('by itself counts from the last input, not the first', async () => {
    const h = await takenOver();
    h.clock.advance(IDLE_FOR_MS / 2);
    const last = h.clock.now();
    h.driver.personLastSeenAt = async () => last;
    h.clock.advance(IDLE_FOR_MS / 2);
    await new Promise((r) => setTimeout(r, 5));
    expect(h.view()).toMatchObject({ driver: 'user' });
    h.clock.advance(IDLE_FOR_MS / 2);
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
  });

  it('by itself is tried again after one that failed', async () => {
    const h = await takenOver();
    h.failShows(new Error('the helper died'));
    h.clock.advance(IDLE_FOR_MS);
    await new Promise((r) => setTimeout(r, 5));
    expect(h.view()).toMatchObject({ driver: 'user' });
    h.failShows(undefined);
    h.clock.advance(IDLE_FOR_MS);
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
  });

  it('leaves no release behind to end a later Take over', async () => {
    const h = await takenOver();
    (await handBack(h))();
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
    h.svc.session.drive('c1', 'take-over');
    h.clock.advance(IDLE_FOR_MS * 2);
    await new Promise((r) => setTimeout(r, 5));
    expect(h.view()).toMatchObject({ driver: 'user' });
  });

  it('starts the 2 minutes again once the agent has control', async () => {
    const h = await takenOver();
    (await handBack(h))();
    await vi.waitFor(() => expect(h.view()).toMatchObject({ driver: 'agent' }));
    h.clock.advance(SESSION_IDLE_MS);
    expect(h.view()).toBeUndefined();
  });
});

describe('Stop', () => {
  it('between calls ends the session and fails that chat’s calls until a person writes to it', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c1', 'stop');
    expect(h.view()).toBeUndefined();
    expect(h.shows.at(-1)).toBeNull();
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStoppedError);
    await expect(h.svc.keys('c1', ['a'])).rejects.toBeInstanceOf(ScreenStoppedError);
    // Status is not a screen call.
    await expect(h.svc.statusFor()).resolves.toMatchObject({ reach: 'full' });
    h.svc.session.personMessaged('c1');
    await expect(h.svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
  });

  it('a chat that was not stopped is not affected', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c1', 'stop');
    await expect(h.svc.look('c2', {})).resolves.toMatchObject({ app: 'Finder' });
  });

  it('from the banner stops the chat that has the session', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.person('stop');
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStoppedError);
  });

  it('fails the action in progress with screen_stopped', async () => {
    const h = harness();
    const gap = pauseBetweenKeys(h);
    const pressing = h.svc.keys('c1', ['a', 'b']);
    await gap.reached;
    expect(h.svc.stop()).toBe(true);
    gap.resume();
    await expect(pressing).rejects.toBeInstanceOf(ScreenStoppedError);
  });

  it('works at once while a hand back waits for the person to be still', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.person('input');
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenUserDrivingError);
    const still = await handBack(h);
    const waiting = h.svc.look('c1', {});
    const stopped = expect(waiting).rejects.toBeInstanceOf(ScreenStoppedError);
    h.svc.session.drive('c1', 'stop');
    await stopped;
    expect(h.view()).toBeUndefined();
    // The driver answers late: the finished session is not brought back.
    still();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.view()).toBeUndefined();
  });

  it('works while the banner is still being drawn', async () => {
    const h = harness();
    const still = h.holdAgentBanner();
    const first = h.svc.look('c1', {});
    await vi.waitFor(() => expect(h.shows).toHaveLength(1));
    const stopped = expect(first).rejects.toBeInstanceOf(ScreenStoppedError);
    h.svc.session.drive('c1', 'stop');
    await stopped;
    still();
  });

  it('Stop in Settings stops whichever chat has the session, and is nothing when none does', async () => {
    const h = harness();
    expect(h.svc.stop()).toBe(false);
    await h.svc.look('c1', {});
    expect(h.svc.stop()).toBe(true);
    await expect(h.svc.look('c1', {})).rejects.toBeInstanceOf(ScreenStoppedError);
  });
});

describe('two chats', () => {
  it('the second waits for the first’s session to end, then goes ahead', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    let done = false;
    const second = h.svc.look('c2', {}).then((r) => ((done = true), r));
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    expect(h.view('c2')).toBeUndefined();
    h.clock.advance(SESSION_IDLE_MS);
    await expect(second).resolves.toMatchObject({ app: 'Finder' });
    expect(h.view('c1')).toBeUndefined();
    expect(h.view('c2')).toMatchObject({ driver: 'agent' });
  });

  it('are let in in the order they asked', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    const order: string[] = [];
    const two = h.svc.look('c2', {}).then(() => order.push('c2'));
    await new Promise((r) => setTimeout(r, 5));
    const three = h.svc.look('c3', {}).then(() => order.push('c3'));
    await new Promise((r) => setTimeout(r, 5));
    h.svc.session.chatRested('c1');
    await two;
    h.svc.session.chatRested('c2');
    await three;
    expect(order).toEqual(['c2', 'c3']);
  });

  it('a call that waits 10 minutes fails screen_busy, naming the chat that has it', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    // c1 keeps the screen: it is acting again before 2 minutes pass, and is mid-action at 10.
    const gap = pauseBetweenKeys(h);
    const acting = h.svc.keys('c1', ['a', 'b']);
    await gap.reached;
    const second = h.svc.look('c2', {});
    const failed = expect(second).rejects.toThrow(new ScreenBusyError('Chat c1'));
    await new Promise((r) => setTimeout(r, 5));
    h.clock.advance(QUEUE_WAIT_MS);
    await failed;
    gap.resume();
    await acting;
  });

  it('a call dropped the instant its turn comes passes the turn on', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    const second = h.svc.look('c2', {});
    const third = h.svc.look('c3', {});
    await Promise.resolve();
    const dropped = expect(second).rejects.toBeInstanceOf(ScreenReleasedError);
    h.svc.session.chatRested('c1');
    h.svc.session.chatRested('c2');
    await dropped;
    await third;
    expect(h.view('c3')).toBeDefined();
  });

  it('a queued call is released by its chat’s rest and by Disabled', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    const rested = h.svc.look('c2', {});
    const disabled = h.svc.look('c3', {});
    const e1 = expect(rested).rejects.toBeInstanceOf(ScreenReleasedError);
    const e2 = expect(disabled).rejects.toBeInstanceOf(ScreenDisabledError);
    await new Promise((r) => setTimeout(r, 5));
    h.svc.session.chatRested('c2');
    await e1;
    h.svc.session.disable();
    await e2;
    expect(h.view('c1')).toBeUndefined();
  });

  it('a call waiting on its approval card is dropped when its turn ends', async () => {
    const h = harness();
    let answer!: (v: { approve: boolean; by: 'user' }) => void;
    const svc = new ScreenService({
      driver: h.driver,
      logger,
      clock: h.clock,
      hostName: () => 'Studio Mac',
      mode: () => 'ask',
      setMode: () => undefined,
      experimental: () => true,
      askPermission: () => new Promise((r) => (answer = r)),
      chatName: () => 'Chat',
      sessionChanged: () => undefined,
      stopped: new Set(),
      mayInput: () => undefined,
    });
    const looking = svc.look('c1', {});
    await vi.waitFor(() => expect(answer).toBeDefined());
    const dropped = expect(looking).rejects.toBeInstanceOf(ScreenReleasedError);
    svc.session.chatRested('c1');
    await dropped;
    answer({ approve: true, by: 'user' });
    await new Promise((r) => setTimeout(r, 5));
    expect(h.shows).toEqual([]);
    expect(svc.session.viewOf('c1')).toBeUndefined();
  });
});

describe('who a drive event reaches', () => {
  it('is ignored from a chat that does not have the session', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c2', 'take-over');
    h.svc.session.drive('c2', 'stop');
    h.svc.session.drive('c2', 'hand-back');
    expect(h.view('c1')).toMatchObject({ driver: 'agent' });
    await expect(h.svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
  });

  it('a late press after the session ended reaches nothing', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.clock.advance(SESSION_IDLE_MS);
    h.svc.session.drive('c1', 'stop');
    await expect(h.svc.look('c1', {})).resolves.toMatchObject({ app: 'Finder' });
  });

  it('only a person’s message lifts a Stop: no tool call can', async () => {
    const h = harness();
    await h.svc.look('c1', {});
    h.svc.session.drive('c1', 'stop');
    // Every screen tool, and a hand back or take over, leave it stopped.
    h.svc.session.drive('c1', 'hand-back');
    h.svc.session.drive('c1', 'take-over');
    await expect(h.svc.open('c1', { app: 'Calculator' })).rejects.toBeInstanceOf(
      ScreenStoppedError,
    );
    await expect(h.svc.screenshot('c1')).rejects.toBeInstanceOf(ScreenStoppedError);
  });
});

describe('waiting for a system permission', () => {
  it('takes the banner down, carries the permission, and does not treat input as a take over', async () => {
    let probe: ScreenProbe = {
      reach: 'none',
      apps: [],
      blocked: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
    };
    const h = harness({ probe: () => probe });
    const looking = h.svc.look('c1', {});
    await vi.waitFor(() =>
      expect(h.view()).toMatchObject({ waitingFor: { permission: 'accessibility' } }),
    );
    // Allowing the permission takes the mouse.
    h.person('input');
    expect(h.view()).toMatchObject({ driver: 'agent' });
    // Stop reaches the wait.
    const stopped = expect(looking).rejects.toBeInstanceOf(ScreenStoppedError);
    h.svc.session.drive('c1', 'stop');
    await stopped;
  });

  it('shows the banner only once the permission is given', async () => {
    let probe: ScreenProbe = {
      reach: 'none',
      apps: [],
      blocked: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
    };
    const h = harness({ probe: () => probe });
    const looking = h.svc.look('c1', {});
    await vi.waitFor(() => expect(h.view()?.waitingFor).toBeDefined());
    expect(h.shows).toEqual([]);
    probe = { reach: 'full', apps: [] };
    await expect(looking).resolves.toMatchObject({ app: 'Finder' });
    expect(h.shows).toEqual([{ driver: 'agent', title: 'Chat c1' }]);
    expect(h.view()?.waitingFor).toBeUndefined();
  });
});
