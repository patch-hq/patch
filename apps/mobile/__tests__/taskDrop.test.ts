// lib/taskDrop.ts — where a dragged chat, task or area lands and the op it sends (spec/15 § Tasks grouping).

import { describe, it, expect } from 'vitest';
import {
  autoScrollStep,
  resolveDrop,
  shiftZones,
  slotAnchor,
  SLOT_H,
  type DropData,
  type Zone,
} from '../src/lib/taskDrop';

const data: DropData = {
  areas: [
    { id: 'home', name: 'Home' },
    { id: 'work', name: 'Work' },
    { id: 'play', name: 'Play' },
  ],
  tasks: [
    { id: 'veg', areaId: 'home', name: 'Veg', chatIds: ['c1', 'c2'] },
    { id: 'boiler', areaId: 'home', name: 'Boiler', chatIds: ['c3'] },
    { id: 'sheet', areaId: 'work', name: 'Timesheet', chatIds: [] },
  ],
};

// A list laid out 40px per row, top to bottom.
const rows: Omit<Zone, 'y' | 'h'>[] = [
  { key: 'a-home', kind: 'area', areaId: 'home' },
  { key: 'veg', kind: 'task', taskId: 'veg' },
  { key: 'veg-c1', kind: 'task-chat', taskId: 'veg' },
  { key: 'veg-c2', kind: 'task-chat', taskId: 'veg' },
  { key: 'boiler', kind: 'task', taskId: 'boiler' },
  { key: 'boiler-c3', kind: 'task-chat', taskId: 'boiler' },
  { key: 'nt-home', kind: 'new-task', areaId: 'home' },
  { key: 'a-work', kind: 'area', areaId: 'work' },
  { key: 'sheet', kind: 'task', taskId: 'sheet' },
  { key: 'sheet-e', kind: 'task-empty', taskId: 'sheet' },
  { key: 'nt-work', kind: 'new-task', areaId: 'work' },
  { key: 'a-play', kind: 'area', areaId: 'play' },
  { key: 'nt-play', kind: 'new-task', areaId: 'play' },
  { key: 'new-area', kind: 'new-area' },
  { key: 'unsorted', kind: 'unsorted' },
  { key: 'loose', kind: 'unsorted-chat' },
];
const zones: Zone[] = rows.map((r, i) => ({ ...r, y: i * 40, h: 40 }));
/** Content y of the middle (or upper / lower quarter) of a row. */
const at = (key: string, frac = 0.5): number => {
  const z = zones.find((q) => q.key === key)!;
  return z.y + z.h * frac;
};
const drop = (
  subject: Parameters<typeof resolveDrop>[0],
  key: string,
  frac?: number,
): ReturnType<typeof resolveDrop> => resolveDrop(subject, at(key, frac), zones, data);

describe('a dragged chat', () => {
  it('over any row of another task goes in that task', () => {
    for (const key of ['boiler', 'boiler-c3']) {
      expect(drop({ kind: 'chat', id: 'c1' }, key)).toEqual({
        target: { kind: 'chat-into', taskId: 'boiler' },
        op: { kind: 'chat.assign', chatId: 'c1', taskId: 'boiler' },
      });
    }
    expect(drop({ kind: 'chat', id: 'c1' }, 'sheet-e')?.op).toMatchObject({ taskId: 'sheet' });
  });

  it('over Unsorted takes it out of its task', () => {
    for (const key of ['unsorted', 'loose']) {
      expect(drop({ kind: 'chat', id: 'c1' }, key)).toEqual({
        target: { kind: 'chat-into', taskId: null },
        op: { kind: 'chat.assign', chatId: 'c1', taskId: null },
      });
    }
  });

  it('on its own task does nothing, and so does an Unsorted chat over Unsorted', () => {
    expect(drop({ kind: 'chat', id: 'c1' }, 'veg')).toBeNull();
    expect(drop({ kind: 'chat', id: 'c2' }, 'veg-c1')).toBeNull();
    expect(drop({ kind: 'chat', id: 'loose-one' }, 'unsorted')).toBeNull();
  });

  it('over a header, a New task line or New area is nowhere', () => {
    for (const key of ['a-home', 'nt-home', 'new-area']) {
      expect(drop({ kind: 'chat', id: 'c1' }, key)).toBeNull();
    }
  });

  it('an unsorted chat dropped on a task is filed there', () => {
    expect(drop({ kind: 'chat', id: 'loose-one' }, 'veg')?.op).toEqual({
      kind: 'chat.assign',
      chatId: 'loose-one',
      taskId: 'veg',
    });
  });
});

describe('a dragged task', () => {
  const sub = { kind: 'task', id: 'veg' } as const;

  it('over the upper half of a task goes before it, over the lower half after it', () => {
    expect(drop({ kind: 'task', id: 'sheet' }, 'veg', 0.1)?.op).toEqual({
      kind: 'task.place',
      id: 'sheet',
      areaId: 'home',
      beforeId: 'veg',
    });
    // The block is the task and its chats: the lower half is below their midpoint.
    expect(drop({ kind: 'task', id: 'sheet' }, 'veg-c2', 0.9)?.op).toMatchObject({
      areaId: 'home',
      beforeId: 'boiler',
    });
  });

  it('after the last task of an area goes last in it', () => {
    expect(drop({ kind: 'task', id: 'sheet' }, 'boiler-c3', 0.9)?.op).toEqual({
      kind: 'task.place',
      id: 'sheet',
      areaId: 'home',
      beforeId: null,
    });
  });

  it('over an area header goes first in that area, over its New task line last', () => {
    expect(drop(sub, 'a-work')?.op).toEqual({
      kind: 'task.place',
      id: 'veg',
      areaId: 'work',
      beforeId: 'sheet',
    });
    expect(drop(sub, 'nt-work')?.op).toMatchObject({ areaId: 'work', beforeId: null });
  });

  it('into an empty area', () => {
    expect(drop(sub, 'a-play')?.op).toMatchObject({ areaId: 'play', beforeId: null });
    expect(drop(sub, 'nt-play')?.target).toEqual({
      kind: 'task-place',
      areaId: 'play',
      beforeId: null,
    });
  });

  it('where it already is does nothing', () => {
    expect(drop(sub, 'veg', 0.1)).toBeNull(); // before itself
    expect(drop(sub, 'veg-c2', 0.9)).toBeNull(); // after itself = before the next one
    expect(drop(sub, 'boiler', 0.1)).toBeNull(); // between itself and its next sibling
    expect(drop(sub, 'a-home')).toBeNull(); // already first
    expect(drop({ kind: 'task', id: 'boiler' }, 'nt-home')).toBeNull(); // already last
    expect(drop({ kind: 'task', id: 'sheet' }, 'a-work')).toBeNull(); // sole task of its area
  });

  it('over Unsorted, New area or nothing known is nowhere', () => {
    expect(drop(sub, 'unsorted')).toBeNull();
    expect(drop(sub, 'new-area')).toBeNull();
    expect(resolveDrop(sub, 10, [], data)).toBeNull();
    expect(drop({ kind: 'task', id: 'gone' }, 'a-work')).toBeNull();
  });
});

describe('a dragged area', () => {
  it('between areas goes before the one whose upper half it is over', () => {
    expect(drop({ kind: 'area', id: 'play' }, 'a-home', 0.1)?.op).toEqual({
      kind: 'area.place',
      id: 'play',
      beforeId: 'home',
    });
    // An area's block runs from its header to its New task line.
    expect(drop({ kind: 'area', id: 'play' }, 'nt-home', 0.9)?.op).toEqual({
      kind: 'area.place',
      id: 'play',
      beforeId: 'work',
    });
  });

  it('past the last area, over New area or Unsorted, goes last', () => {
    for (const key of ['new-area', 'unsorted', 'loose']) {
      expect(drop({ kind: 'area', id: 'home' }, key)?.op).toEqual({
        kind: 'area.place',
        id: 'home',
        beforeId: null,
      });
    }
  });

  it('where it already is does nothing', () => {
    expect(drop({ kind: 'area', id: 'work' }, 'a-work', 0.1)).toBeNull();
    expect(drop({ kind: 'area', id: 'work' }, 'nt-work', 0.9)).toBeNull();
    expect(drop({ kind: 'area', id: 'work' }, 'a-play', 0.1)).toBeNull();
    expect(drop({ kind: 'area', id: 'play' }, 'new-area')).toBeNull();
    expect(drop({ kind: 'area', id: 'home' }, 'a-home', 0.1)).toBeNull();
  });
});

describe('the slot', () => {
  it('anchors where each target would open it', () => {
    expect(slotAnchor({ kind: 'chat-into', taskId: 'boiler' }, zones)).toBe(at('boiler-c3', 1));
    expect(slotAnchor({ kind: 'chat-into', taskId: null }, zones)).toBe(at('loose', 1));
    expect(slotAnchor({ kind: 'task-place', areaId: 'home', beforeId: 'boiler' }, zones)).toBe(
      at('boiler', 0),
    );
    expect(slotAnchor({ kind: 'task-place', areaId: 'work', beforeId: null }, zones)).toBe(
      at('nt-work', 0),
    );
    expect(slotAnchor({ kind: 'area-place', beforeId: 'play' }, zones)).toBe(at('a-play', 0));
    expect(slotAnchor({ kind: 'area-place', beforeId: null }, zones)).toBe(at('new-area', 0));
    expect(slotAnchor(null, zones)).toBeNull();
  });

  it('pushes the rows at and below it down by its height', () => {
    const shifted = shiftZones(zones, at('boiler', 0));
    expect(shifted.find((z) => z.key === 'veg-c2')!.y).toBe(at('veg-c2', 0));
    expect(shifted.find((z) => z.key === 'boiler')!.y).toBe(at('boiler', 0) + SLOT_H);
    expect(shiftZones(zones, null)).toEqual(zones);
  });
});

describe('auto-scroll', () => {
  it('is still in the middle, scrolls up near the top and down near the bottom, faster at the edge', () => {
    expect(autoScrollStep(400, 100, 700)).toBe(0);
    expect(autoScrollStep(150, 100, 700)).toBeLessThan(0);
    expect(autoScrollStep(650, 100, 700)).toBeGreaterThan(0);
    expect(Math.abs(autoScrollStep(105, 100, 700))).toBeGreaterThan(
      Math.abs(autoScrollStep(150, 100, 700)),
    );
    expect(autoScrollStep(50, 100, 700)).toBe(-18);
    expect(autoScrollStep(900, 100, 700)).toBe(18);
  });
});
