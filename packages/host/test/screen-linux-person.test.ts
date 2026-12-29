// Linux has no input stream, only "when input last happened": the driver tells a person's input
// from its own by comparing that with its own last event, and holds the agent's banner back until
// the person has been still (spec/02 § Screen control — Telling a person from the agent).

import { describe, expect, it } from 'vitest';
import type { InputGuard, PersonAction } from '../src/screen/driver.js';
import { PersonWatch } from '../src/screen/linux/person.js';

function setup(start = 1_000_000) {
  const clock = { now: start, lastInput: (start - 60_000) as number | undefined };
  const seen: PersonAction[] = [];
  const watch = new PersonWatch({
    now: () => clock.now,
    // Time only passes while the driver sleeps or an event posts.
    sleep: async (ms) => void (clock.now += ms),
    lastInputAt: async () => clock.lastInput,
  });
  watch.onPerson((a) => seen.push(a));
  const posted: string[] = [];
  const guard: InputGuard = {
    step: async () => undefined,
    patch: false,
    input: async (post) => post(),
    release: async (post) => post(),
  };
  /** One event of ours: it takes `ms` and the system dates it mid-post. */
  const post =
    (what: string, ms = 4) =>
    async () => {
      clock.now += ms / 2;
      clock.lastInput = clock.now;
      clock.now += ms / 2;
      posted.push(what);
    };
  return { clock, watch, seen, posted, guard: watch.guard(guard), post };
}

const bannerOf = (driver: 'agent' | 'user' | null) =>
  driver === null ? null : ({ driver, title: 'Chat' } as const);

describe('telling a person from the driver', () => {
  it('does not mistake its own events for a person, at typing speed', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    for (const ch of 'hello world') {
      await t.guard.input(t.post(ch));
      t.clock.now += 20;
    }
    expect(t.posted).toHaveLength(11);
    expect(t.seen).toEqual([]);
  });

  it('reports a key pressed between two of ours, before the next one posts', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    await t.guard.input(t.post('a'));
    await t.guard.input(t.post('b'));
    t.clock.now += 8;
    t.clock.lastInput = t.clock.now; // a person's key, 8ms after ours finished
    t.clock.now += 12;
    await t.guard.input(t.post('c'));
    expect(t.seen).toEqual(['input']);
  });

  it('reports a person’s input at the start of a call, between actions', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    t.clock.now += 30_000;
    t.clock.lastInput = t.clock.now - 5_000;
    await t.watch.check();
    expect(t.seen).toEqual(['input']);
  });

  it('reports a person once, then waits to be shown the agent again', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    t.clock.now += 1_000;
    t.clock.lastInput = t.clock.now;
    await t.watch.check();
    t.clock.now += 1_000;
    t.clock.lastInput = t.clock.now;
    await t.watch.check();
    expect(t.seen).toEqual(['input']);
  });

  it('reports nothing before a banner is up or once it is cleared', async () => {
    const t = setup();
    t.clock.lastInput = t.clock.now;
    await t.watch.check();
    await t.watch.show(bannerOf('agent'));
    await t.watch.show(null);
    t.clock.now += 1_000;
    t.clock.lastInput = t.clock.now;
    await t.watch.check();
    expect(t.seen).toEqual([]);
  });

  it('says when a person last used the computer, never counting its own events', async () => {
    const t = setup();
    const before = t.clock.lastInput;
    expect(await t.watch.personLastSeenAt()).toBe(before);
    await t.watch.show(bannerOf('agent'));
    await t.guard.input(t.post('a'));
    expect(await t.watch.personLastSeenAt()).toBe(before);
    t.clock.now += 5_000;
    t.clock.lastInput = t.clock.now - 1_000;
    expect(await t.watch.personLastSeenAt()).toBe(t.clock.now - 1_000);
  });

  it('cannot say when the system cannot', async () => {
    const t = setup();
    t.clock.lastInput = undefined;
    expect(await t.watch.personLastSeenAt()).toBeUndefined();
  });
});

describe('the agent has control only once the person is still', () => {
  it('resolves at once when the person has already been still for a second', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    expect(t.seen).toEqual([]);
  });

  it('waits for them to settle, then resolves without reporting input', async () => {
    const t = setup();
    t.clock.lastInput = t.clock.now - 200;
    const began = t.clock.now;
    await t.watch.show(bannerOf('agent'));
    expect(t.clock.now - began).toBeGreaterThanOrEqual(800);
    expect(t.clock.now - began).toBeLessThan(5_000);
    expect(t.seen).toEqual([]);
    // What they did while settling is not a take over.
    await t.watch.check();
    expect(t.seen).toEqual([]);
  });

  it('reports input and resolves when they are still in use after 5 seconds', async () => {
    const t = setup();
    const busy = async (ms: number) => {
      t.clock.now += ms;
      t.clock.lastInput = t.clock.now;
    };
    const watch = new PersonWatch({
      now: () => t.clock.now,
      sleep: busy,
      lastInputAt: async () => t.clock.lastInput,
    });
    watch.onPerson((a) => t.seen.push(a));
    t.clock.lastInput = t.clock.now;
    const began = t.clock.now;
    await watch.show(bannerOf('agent'));
    expect(t.seen).toEqual(['input']);
    expect(t.clock.now - began).toBeGreaterThanOrEqual(5_000);
  });

  it('gives up quietly when replaced while waiting', async () => {
    const t = setup();
    t.clock.lastInput = t.clock.now;
    const waiting = t.watch.show(bannerOf('agent'));
    await t.watch.show(null);
    await waiting;
    t.clock.now += 10_000;
    t.clock.lastInput = t.clock.now;
    await t.watch.check();
    expect(t.seen).toEqual([]);
  });

  it('showing the person’s banner stops reporting', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    await t.watch.show(bannerOf('user'));
    t.clock.now += 2_000;
    t.clock.lastInput = t.clock.now;
    await t.watch.check();
    expect(t.seen).toEqual([]);
  });
});
