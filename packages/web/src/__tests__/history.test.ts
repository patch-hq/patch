import { describe, expect, it } from 'vitest';
import { HISTORY_CAP, canGo, forget, record, retarget, selectionOf } from '../model/history.js';
import type { History, Selection } from '../model/types.js';
import { chat, group, layout, ws } from './layoutFixtures.js';

const sel = (tabId: string, ref = chat(tabId)): Selection => ({
  groupId: 'g',
  workspaceId: 'w',
  tabId,
  ref,
});
const at = (ids: string[], cursor = ids.length - 1): History => ({
  entries: ids.map((id) => sel(id)),
  at: cursor,
});
const ids = (h: History): string[] => h.entries.map((e) => e.tabId);

describe('selectionOf', () => {
  it('is the focused group, its workspace, active tab and that tab’s ref', () => {
    const w = ws('w', [chat('a'), chat('b')], 1);
    expect(selectionOf(layout(group('g', 'w'), 'g', w))).toEqual({
      groupId: 'g',
      workspaceId: 'w',
      tabId: 'w-t1',
      ref: chat('b'),
    });
  });
});

describe('record', () => {
  it('pushes after the cursor and drops the forward part', () => {
    expect(ids(record(at(['a', 'b', 'c'], 0), sel('x')))).toEqual(['a', 'x']);
  });

  it('ignores the selection it is already on', () => {
    const h = at(['a', 'b']);
    expect(record(h, sel('b'))).toBe(h);
  });

  it('records the same tab on a different ref', () => {
    expect(record(at(['a']), sel('a', chat('z'))).entries).toHaveLength(2);
  });

  it('keeps the newest HISTORY_CAP entries', () => {
    let h = at(['0']);
    for (let i = 1; i < HISTORY_CAP + 10; i++) h = record(h, sel(String(i)));
    expect(h.entries).toHaveLength(HISTORY_CAP);
    expect(h.entries.at(-1)!.tabId).toBe(String(HISTORY_CAP + 9));
    expect(h.at).toBe(HISTORY_CAP - 1);
  });
});

describe('canGo', () => {
  it('is false off either end', () => {
    const h = at(['a', 'b'], 0);
    expect([canGo(h, -1), canGo(h, 1)]).toEqual([false, true]);
  });
});

describe('forget', () => {
  it('drops dead entries and the repeat they leave beside each other', () => {
    const out = forget(at(['a', 'x', 'a', 'b']), (e) => e.tabId !== 'x');
    expect(ids(out)).toEqual(['a', 'b']);
  });

  it('keeps the cursor on its entry', () => {
    expect(forget(at(['x', 'a', 'b'], 2), (e) => e.tabId !== 'x').at).toBe(1);
  });

  it('moves the cursor to the previous entry when its own is dropped', () => {
    expect(forget(at(['a', 'b', 'x', 'c'], 2), (e) => e.tabId !== 'x').at).toBe(1);
  });

  it('puts the cursor on the first survivor when every earlier entry is dropped', () => {
    expect(forget(at(['x', 'a'], 0), (e) => e.tabId !== 'x')).toMatchObject({ at: 0 });
  });
});

describe('retarget', () => {
  it('rewrites the tab’s entries for that ref and no others', () => {
    const h: History = {
      entries: [sel('t', chat('draft')), sel('t', chat('other')), sel('u', chat('draft'))],
      at: 0,
    };
    expect(retarget(h, 't', chat('draft'), chat('real')).entries.map((e) => e.ref)).toEqual([
      chat('real'),
      chat('other'),
      chat('draft'),
    ]);
  });
});
