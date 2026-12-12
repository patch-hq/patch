import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  SNOOZE_UNTIL_COMPLETE,
  inSnoozedSection,
  needsGoal,
  projectSnoozeLine,
  runSnooze,
  snoozeChoices,
  snoozeStateLine,
  snoozeUntilDone,
  snoozeWithGoal,
  type SnoozeDeps,
  type SnoozeGoalDeps,
  type SnoozeRow,
  type GoalSetInput,
} from '../src/index.js';

const HOURS = { morningHour: 9, eveningHour: 17 };
const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0, ms = 0) =>
  new Date(y, m - 1, d, h, min, s, ms).getTime();
const choice = (now: number, id: string) => {
  const c = snoozeChoices(HOURS, now).find((k) => k.id === id);
  return c ? new Date(c.until) : undefined;
};
const ids = (now: number) => snoozeChoices(HOURS, now).map((c) => c.id);

let tz: string | undefined;
beforeAll(() => {
  tz = process.env.TZ;
  process.env.TZ = 'Europe/London';
});
afterAll(() => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
});

describe('snoozeChoices', () => {
  it('runs in Europe/London so the transitions below are real', () => {
    expect(new Date(2026, 9, 25, 12).getTimezoneOffset()).toBe(0);
    expect(new Date(2026, 5, 1, 12).getTimezoneOffset()).toBe(-60);
  });

  it('lists Until done first, then the times with their resolved wake', () => {
    const now = local(2026, 10, 21, 8);
    expect(snoozeChoices(HOURS, now).map((c) => [c.label, c.detail])).toEqual([
      ['Until done', 'turns, goals and agents complete'],
      ['30 minutes', '08:30'],
      ['1 hour', '09:00'],
      ['This evening', '17:00'],
      ['Tomorrow morning', 'Thu 09:00'],
      ['Next week', 'Mon 09:00'],
    ]);
    expect(snoozeChoices(HOURS, now)[0]!.until).toBe(SNOOZE_UNTIL_COMPLETE);
  });

  it('follows the account hours', () => {
    const now = local(2026, 10, 21, 8);
    const c = snoozeChoices({ morningHour: 7, eveningHour: 19 }, now);
    expect(c.find((k) => k.id === 'evening')!.detail).toBe('19:00');
    expect(c.find((k) => k.id === 'tomorrow-morning')!.detail).toBe('Thu 07:00');
  });

  it('hides This evening from the evening hour on, never offering tomorrow evening', () => {
    expect(ids(local(2026, 10, 15, 16, 59, 59, 999))).toContain('evening');
    expect(ids(local(2026, 10, 15, 17, 0))).not.toContain('evening');
    expect(ids(local(2026, 10, 15, 23, 30))).not.toContain('evening');
  });

  it('drops Next week on a Sunday, when it is Tomorrow morning', () => {
    expect(ids(local(2026, 10, 25, 10))).not.toContain('next-week');
    expect(ids(local(2026, 10, 25, 10))).toContain('tomorrow-morning');
  });

  it('drops a choice within 15 minutes of an earlier one', () => {
    expect(ids(local(2026, 10, 21, 16, 40))).not.toContain('evening');
    expect(ids(local(2026, 10, 21, 16, 44))).not.toContain('evening');
    expect(ids(local(2026, 10, 21, 15, 0))).toContain('evening');
  });

  it('Tomorrow morning across the clocks going back is 09:00 local, 14 hours away', () => {
    const now = local(2026, 10, 24, 20, 0);
    const r = choice(now, 'tomorrow-morning')!;
    expect([r.getDate(), r.getHours()]).toEqual([25, 9]);
    expect(r.getTime() - now).toBe(14 * 3_600_000);
  });

  it('Tomorrow morning and Next week across the clocks going forward stay at 09:00 local', () => {
    const t = choice(local(2026, 3, 28, 20, 0), 'tomorrow-morning')!;
    expect([t.getDate(), t.getHours()]).toEqual([29, 9]);
    const w = choice(local(2026, 3, 27, 12, 0), 'next-week')!;
    expect([w.getMonth(), w.getDate(), w.getDay(), w.getHours()]).toEqual([2, 30, 1, 9]);
  });

  it.each([
    ['Mon 26 Oct', local(2026, 10, 26, 7, 0), 2],
    ['Sat 24 Oct', local(2026, 10, 24, 9, 0), 26],
    ['Fri 30 Oct (month rollover)', local(2026, 10, 30, 9, 0), 2],
  ])('Next week from %s lands on a Monday at 09:00', (_n, now, day) => {
    const r = choice(now, 'next-week')!;
    expect([r.getDay(), r.getHours(), r.getDate()]).toEqual([1, 9, day]);
  });

  it('every choice is strictly after now across both clock changes and a year end', () => {
    const edges = [local(2026, 3, 29), local(2026, 10, 25), local(2026, 12, 31, 23)];
    for (const e of edges) {
      for (let i = 0; i < 96; i++) {
        const now = e - 24 * 3_600_000 + i * 1_800_000 + 17;
        for (const c of snoozeChoices(HOURS, now)) expect(c.until).toBeGreaterThan(now);
      }
    }
  });
});

const row = (over: Partial<SnoozeRow> = {}): SnoozeRow => ({
  chatId: 'a',
  snoozedUntil: null,
  goalSet: null,
  ...over,
});

describe('needsGoal', () => {
  it.each([
    ['an idle chat with no goal', row(), true],
    ['a chat with a goal', row({ goalSet: {} }), false],
    ['a running turn with no goal', row({ chatStatus: { state: 'running' } }), false],
    ['running agents with no goal', row({ runningAgents: 2 }), false],
    ['a one-shot self-wake with no goal', row({ pendingWake: {} }), false],
    ['a looping self-wake', row({ pendingWake: { every: 60_000 } }), true],
    ['a failed chat', row({ chatStatus: { state: 'failed' } }), true],
  ])('%s', (_n, r, want) => expect(needsGoal(r)).toBe(want));
});

describe('snoozed display', () => {
  const now = local(2026, 10, 21, 8);
  it('inSnoozedSection is snoozed in the future and not shown', () => {
    expect(inSnoozedSection({ snoozedUntil: now + 1 }, now)).toBe(true);
    expect(inSnoozedSection({ snoozedUntil: now }, now)).toBe(false);
    expect(inSnoozedSection({ snoozedUntil: null }, now)).toBe(false);
    expect(inSnoozedSection({ snoozedUntil: now + 1, snoozeShown: true }, now)).toBe(false);
  });
  it('snoozeStateLine names the wake', () => {
    expect(snoozeStateLine(SNOOZE_UNTIL_COMPLETE, now)).toBe('snoozed until done');
    expect(snoozeStateLine(local(2026, 10, 22, 11), now)).toBe('snoozed until Thu 11:00');
  });
  it('projectSnoozeLine counts the section and names the earliest timed wake', () => {
    const rows = [
      { snoozedUntil: local(2026, 10, 23, 9) },
      { snoozedUntil: local(2026, 10, 22, 11) },
      { snoozedUntil: SNOOZE_UNTIL_COMPLETE },
      { snoozedUntil: local(2026, 10, 22, 8), snoozeShown: true },
      { snoozedUntil: null },
    ];
    expect(projectSnoozeLine(rows, now)).toEqual({ count: '3 snoozed', back: 'back Thu 11:00' });
    expect(projectSnoozeLine([{ snoozedUntil: SNOOZE_UNTIL_COMPLETE }], now)).toEqual({
      count: '1 snoozed',
      back: 'back when done',
    });
    expect(projectSnoozeLine([{ snoozedUntil: null }], now)).toBeNull();
  });
});

function harness(over: Partial<SnoozeGoalDeps> = {}) {
  const local: Record<string, number | null> = {};
  const calls: Array<[string, number | null, string | undefined, boolean | undefined]> = [];
  const toasts: Array<{ title: string; undo: () => void }> = [];
  const errors: string[] = [];
  const left: string[][] = [];
  const deps: SnoozeGoalDeps = {
    setLocal: (id, until) => void (local[id] = until),
    request: (id, until, setId, waitForSet) => {
      calls.push([id, until, setId, waitForSet]);
      return Promise.resolve();
    },
    toast: (title, undo) => void toasts.push({ title, undo }),
    error: (_t, detail) => void errors.push(detail),
    leave: (ids) => void left.push(ids),
    setGoal: () => Promise.resolve(),
    ...over,
  };
  return { deps: deps as SnoozeDeps & SnoozeGoalDeps, local, calls, toasts, errors, left };
}

describe('runSnooze', () => {
  const T = Date.now() + 3_600_000;
  it('leaves, flips every chat, asks for each under one set id, and toasts', async () => {
    const h = harness();
    await runSnooze(h.deps, {
      targets: [row({ chatId: 'a' }), row({ chatId: 'b' })],
      until: T,
      name: 'work',
      scope: 'set',
    });
    expect(h.left).toEqual([['a', 'b']]);
    expect(h.local).toEqual({ a: T, b: T });
    expect(new Set(h.calls.map((c) => c[2])).size).toBe(1);
    expect(h.calls.every((c) => c[3] === false)).toBe(true);
    expect(h.toasts[0]!.title).toMatch(/^work snoozed until /);
  });

  it('sends a set until-done busy chats first, one at a time, with waitForSet', async () => {
    const order: string[] = [];
    const h = harness({
      request: async (id, _u, _s, wait) => {
        order.push(`${id}:${wait}`);
      },
    });
    await runSnooze(h.deps, {
      targets: [
        row({ chatId: 'idle' }),
        row({ chatId: 'busy', chatStatus: { state: 'running' } }),
        row({ chatId: 'agents', runningAgents: 1 }),
      ],
      until: SNOOZE_UNTIL_COMPLETE,
      name: 'work',
      scope: 'set',
    });
    expect(order).toEqual(['busy:true', 'agents:true', 'idle:true']);
    expect(h.toasts[0]!.title).toBe('work snoozed until done');
  });

  it('a single chat until done does not wait for a set', async () => {
    const h = harness();
    await runSnooze(h.deps, {
      targets: [row()],
      until: SNOOZE_UNTIL_COMPLETE,
      name: 'x',
      scope: 'chat',
    });
    expect(h.calls[0]![3]).toBe(false);
  });

  it('puts back only the chat the host refused, and says why', async () => {
    const h = harness({
      request: (id) =>
        id === 'b' ? Promise.reject(new Error('nothing to wait for')) : Promise.resolve(),
    });
    await runSnooze(h.deps, {
      targets: [row({ chatId: 'a', snoozedUntil: 5 }), row({ chatId: 'b', snoozedUntil: 5 })],
      until: T,
      name: 'x',
      scope: 'set',
    });
    expect(h.local).toEqual({ a: T, b: 5 });
    expect(h.errors).toEqual(['nothing to wait for']);
  });

  it('Undo restores each chat to its previous wake time, and drops one already gone', async () => {
    const h = harness();
    const future = Date.now() + 9_000_000;
    await runSnooze(h.deps, {
      targets: [
        row({ chatId: 'a', snoozedUntil: future }),
        row({ chatId: 'b', snoozedUntil: Date.now() - 1 }),
        row({ chatId: 'c' }),
      ],
      until: T,
      name: 'x',
      scope: 'set',
    });
    h.calls.length = 0;
    h.toasts[0]!.undo();
    expect(h.local).toEqual({ a: future, b: null, c: null });
    expect(h.calls.map((c) => [c[0], c[1]])).toEqual([
      ['a', future],
      ['b', null],
      ['c', null],
    ]);
  });

  it('puts the snooze back if Undo is refused', async () => {
    const h2 = harness({ request: () => Promise.reject(new Error('down')) });
    await runSnooze(h2.deps, { targets: [row()], until: T, name: 'x', scope: 'chat' });
    h2.toasts[0]!.undo();
    await vi.waitFor(() => expect(h2.errors).toContain('down'));
    expect(h2.local['a']).toBe(T);
  });
});

const goals: GoalSetInput = {
  goals: [{ id: 'g', kind: 'prose', text: 'finish it', items: [] }],
  strictness: 'review',
  checkInEvery: null,
  remindEvery: null,
};

describe('snoozeWithGoal', () => {
  it('sets the goal, then snoozes until done', async () => {
    const order: string[] = [];
    const h = harness({
      setGoal: async () => void order.push('goal'),
      request: async () => void order.push('snooze'),
    });
    await snoozeWithGoal(h.deps, row(), goals, 'chat');
    expect(order).toEqual(['goal', 'snooze']);
    expect(h.toasts[0]!.title).toBe('chat snoozed until done');
  });

  it('does not snooze when the goal is refused', async () => {
    const h = harness({ setGoal: () => Promise.reject(new Error('no')) });
    await snoozeWithGoal(h.deps, row(), goals, 'chat');
    expect(h.calls).toEqual([]);
    expect(h.local).toEqual({});
    expect(h.errors).toEqual(['no']);
  });
});

describe('snoozeUntilDone', () => {
  it('asks for a goal when the chat has none, and snoozes nothing', () => {
    const h = harness();
    const askGoal = vi.fn();
    snoozeUntilDone(h.deps, row(), 'chat', askGoal);
    expect(askGoal).toHaveBeenCalledOnce();
    expect(h.calls).toEqual([]);
  });

  it('snoozes at once, until done, when the chat has a goal', () => {
    const h = harness();
    const askGoal = vi.fn();
    snoozeUntilDone(h.deps, row({ goalSet: {} }), 'chat', askGoal);
    expect(askGoal).not.toHaveBeenCalled();
    expect(h.local).toEqual({ a: SNOOZE_UNTIL_COMPLETE });
  });
});
