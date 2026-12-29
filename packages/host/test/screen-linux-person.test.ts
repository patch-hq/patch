// Linux has no input stream, only "when input last happened": the driver tells a person's input
// from its own by comparing that with its own last event, and waits a moment for the person to be
// still before the agent has control (spec/02 § Screen control — Telling a person from the agent).

import { describe, expect, it } from 'vitest';
import type { InputGuard } from '../src/screen/driver.js';
import { PersonWatch } from '../src/screen/linux/person.js';

function setup(start = 1_000_000) {
  const clock = { now: start, lastInput: (start - 60_000) as number | undefined };
  const watch = new PersonWatch({
    now: () => clock.now,
    // Time only passes while the driver sleeps or an event posts.
    sleep: async (ms) => void (clock.now += ms),
    lastInputAt: async () => clock.lastInput,
  });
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
  return { clock, watch, posted, guard: watch.guard(guard), post };
}

const bannerOf = (driver: 'agent' | 'user' | null) =>
  driver === null ? null : ({ driver, title: 'Chat' } as const);

describe('telling a person from the driver', () => {
  it('does not mistake its own events for a person, at typing speed', async () => {
    const t = setup();
    const before = t.clock.lastInput;
    await t.watch.show(bannerOf('agent'));
    for (const ch of 'hello world') {
      await t.guard.input(t.post(ch));
      t.clock.now += 20;
    }
    expect(t.posted).toHaveLength(11);
    expect(await t.watch.personLastSeenAt()).toBe(before);
  });

  it('notes a key a person pressed between two of ours', async () => {
    const t = setup();
    await t.watch.show(bannerOf('agent'));
    await t.guard.input(t.post('a'));
    t.clock.now += 8;
    t.clock.lastInput = t.clock.now; // a person's key, 8ms after ours finished
    const theirs = t.clock.now;
    t.clock.now += 12;
    await t.guard.input(t.post('b'));
    expect(await t.watch.personLastSeenAt()).toBe(theirs);
    expect(t.posted).toEqual(['a', 'b']);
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

describe('waiting for the person to be still before the agent has control', () => {
  it('resolves at once when the person has already been still for a second', async () => {
    const t = setup();
    const began = t.clock.now;
    await t.watch.show(bannerOf('agent'));
    expect(t.clock.now).toBe(began);
  });

  it('waits for them to settle', async () => {
    const t = setup();
    t.clock.lastInput = t.clock.now - 200;
    const began = t.clock.now;
    await t.watch.show(bannerOf('agent'));
    expect(t.clock.now - began).toBeGreaterThanOrEqual(800);
    expect(t.clock.now - began).toBeLessThan(5_000);
  });

  it('goes ahead after 5 seconds if they never settle', async () => {
    const t = setup();
    const watch = new PersonWatch({
      now: () => t.clock.now,
      sleep: async (ms) => void (t.clock.now += ms),
      lastInputAt: async () => t.clock.now,
    });
    const began = t.clock.now;
    await watch.show(bannerOf('agent'));
    expect(t.clock.now - began).toBe(5_000);
  });

  it('gives up quietly when replaced while waiting', async () => {
    const t = setup();
    t.clock.lastInput = t.clock.now;
    const began = t.clock.now;
    const waiting = t.watch.show(bannerOf('agent'));
    await t.watch.show(null);
    await waiting;
    expect(t.clock.now - began).toBeLessThan(1_000);
  });
});
