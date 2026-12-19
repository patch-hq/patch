// Snooze visibility on the server (spec/04 § Snooze) at the instants where a
// chat could surface early or in two places: the exact wake millisecond, a
// snooze that moves later, an unsnooze, and a snooze that is not on an
// `active` chat. Every surface reads the same registry, so these are what the
// "cross-device" view of a snooze is made of.

import { describe, it, expect } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { stateRig, type StateRig } from './helpers/chat-state-rig.js';

const T0 = 1_700_000_000_000;

async function reg(now: () => number): Promise<StateRig> {
  const r = await stateRig({ now });
  await r.observe({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/x' });
  return r;
}

async function state(r: StateRig, extra: Record<string, unknown>, lastUpdated = 1): Promise<void> {
  await r.observe({
    type: 'chat.state',
    permissionMode: 'bypassPermissions',
    chatId: 'c1',
    activity: 'idle',
    lastUpdated,
    status: 'active',
    folder: '/x',
    ...extra,
  } as WireEvent);
}

const active = async (r: StateRig) => (await r.list()).map((c) => c.chatId);
const snoozed = async (r: StateRig) => (await r.list({ section: 'snoozed' })).map((c) => c.chatId);

describe('StateRig snooze boundaries', () => {
  it('is snoozed up to the millisecond before the wake time and active at it', async () => {
    let now = T0;
    const r = await reg(() => now);
    await state(r, { snoozedUntil: T0 + 1000 });
    now = T0 + 999;
    expect(await active(r)).toEqual([]);
    expect(await snoozed(r)).toEqual(['c1']);
    now = T0 + 1000;
    expect(await active(r)).toEqual(['c1']);
    expect(await snoozed(r)).toEqual([]);
  });

  it('never appears in both the active and snoozed views', async () => {
    let now = T0;
    const r = await reg(() => now);
    await state(r, { snoozedUntil: T0 + 5000 });
    for (now = T0 - 1000; now <= T0 + 6000; now += 250) {
      const a = (await active(r)).includes('c1');
      const s = (await snoozed(r)).includes('c1');
      expect(a !== s, `at +${now - T0}`).toBe(true);
    }
  });

  it('a snooze moved later (from another device) hides a chat that had come back', async () => {
    let now = T0;
    const r = await reg(() => now);
    await state(r, { snoozedUntil: T0 + 1000 });
    now = T0 + 2000;
    expect(await active(r)).toEqual(['c1']);
    await state(r, { snoozedUntil: T0 + 60_000 }, 2);
    expect(await active(r)).toEqual([]);
  });

  it('an unsnooze from another device brings the chat back at once, before the old wake time', async () => {
    const r = await reg(() => T0);
    await state(r, { snoozedUntil: T0 + 3_600_000 });
    expect(await active(r)).toEqual([]);
    await state(r, { snoozedUntil: null }, 2);
    expect(await active(r)).toEqual(['c1']);
    expect(r.get('c1')?.snoozedUntil).toBe(null);
  });

  it('an until-complete snooze stays hidden however far the clock moves', async () => {
    let now = T0;
    const r = await reg(() => now);
    await state(r, { snoozedUntil: SNOOZE_UNTIL_COMPLETE });
    now = T0 + 5 * 365 * 86_400_000;
    expect(await active(r)).toEqual([]);
    expect(await snoozed(r)).toEqual(['c1']);
  });

  it('later events without the field, or with other fields changing, keep the snooze', async () => {
    const r = await reg(() => T0);
    await state(r, { snoozedUntil: T0 + 60_000 });
    await state(r, { activity: 'running' }, 2);
    await state(r, { name: 'renamed' }, 3);
    expect(r.get('c1')?.snoozedUntil).toBe(T0 + 60_000);
    expect(await active(r)).toEqual([]);
  });

  it('a snoozed chat that is archived is not listed as snoozed', async () => {
    const r = await reg(() => T0);
    await state(r, { snoozedUntil: T0 + 60_000, status: 'archived' }, 2);
    expect(await snoozed(r)).toEqual([]);
  });
});
