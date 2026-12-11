import { describe, expect, it } from 'vitest';
import {
  HISTORY_CAP,
  PERSISTED_HISTORY,
  back,
  canBack,
  canForward,
  current,
  forStorage,
  forward,
  newTab,
  prune,
  push,
  refKey,
  replace,
  setDirty,
} from '../model/tab.js';
import type { Tab } from '../model/types.js';
import { chat, file } from './layoutFixtures.js';

const names = (t: Tab): string[] => t.entries.map((e) => (e as { chatId: string }).chatId);
const walked = (...ids: string[]): Tab =>
  ids.slice(1).reduce((t, id) => push(t, chat(id)), newTab(chat(ids[0]!)));

describe('history', () => {
  it('push appends and moves the cursor to it', () => {
    const t = walked('a', 'b', 'c');
    expect(names(t)).toEqual(['a', 'b', 'c']);
    expect(current(t)).toEqual(chat('c'));
  });

  it('push after going back drops the forward entries', () => {
    const t = push(back(back(walked('a', 'b', 'c'))), chat('d'));
    expect(names(t)).toEqual(['a', 'd']);
    expect(canForward(t)).toBe(false);
  });

  it('back and forward walk the entries and stop at the ends', () => {
    const t = walked('a', 'b');
    expect(canBack(newTab(chat('a')))).toBe(false);
    expect(back(newTab(chat('a'))).at).toBe(0);
    const b = back(t);
    expect(current(b)).toEqual(chat('a'));
    expect(canForward(b)).toBe(true);
    expect(forward(b).at).toBe(1);
    expect(forward(t)).toBe(t);
  });

  it('replace swaps the current entry without adding history', () => {
    const t = replace(back(walked('a', 'b')), chat('z'));
    expect(names(t)).toEqual(['z', 'b']);
    expect(t.at).toBe(0);
  });

  it('keeps only the newest HISTORY_CAP entries', () => {
    const t = walked(...Array.from({ length: HISTORY_CAP + 10 }, (_, i) => `c${i}`));
    expect(t.entries).toHaveLength(HISTORY_CAP);
    expect(current(t)).toEqual(chat(`c${HISTORY_CAP + 9}`));
    expect(t.entries[0]).toEqual(chat('c10'));
  });
});

describe('prune', () => {
  const gone = (r: { kind: string; chatId?: string }): boolean => r.chatId === 'x';

  it('is null when the current entry is gone', () => {
    expect(prune(walked('a', 'x'), gone)).toBeNull();
  });

  it('drops matching entries and keeps the cursor on the same page', () => {
    const t = prune(walked('a', 'x', 'b', 'c'), gone)!;
    expect(names(t)).toEqual(['a', 'b', 'c']);
    expect(current(t)).toEqual(chat('c'));
    const mid = prune(back(walked('a', 'x', 'b', 'c')), gone)!;
    expect(current(mid)).toEqual(chat('b'));
    expect(mid.at).toBe(1);
  });

  it('does not leave the same page twice in a row, so Back never appears to do nothing', () => {
    const t = prune(walked('a', 'x', 'a'), gone)!;
    expect(names(t)).toEqual(['a']);
    expect(t.at).toBe(0);
  });

  it('returns the same tab when nothing matches', () => {
    const t = walked('a', 'b');
    expect(prune(t, gone)).toBe(t);
  });
});

describe('refKey', () => {
  it('is equal for the same page and differs by identity fields only', () => {
    expect(refKey(chat('a'))).toBe(refKey(chat('a')));
    expect(refKey(chat('a'))).not.toBe(refKey(chat('b')));
    expect(refKey(file('a', '/x'))).not.toBe(refKey(file('a', '/y')));
    expect(refKey({ kind: 'settings' })).toBe(refKey({ kind: 'settings', page: 'usage' }));
  });

  it('does not confuse kinds or separator characters', () => {
    expect(refKey(chat('a'))).not.toBe(refKey({ kind: 'terminal', chatId: 'a' }));
    expect(refKey(file('a:b', 'c'))).not.toBe(refKey(file('a', 'b:c')));
  });

  it('separates optional identity fields', () => {
    expect(refKey({ kind: 'newChat' })).not.toBe(refKey({ kind: 'newChat', draft: 'd1' }));
    expect(refKey({ kind: 'newChat', draft: 'd1', folder: '/a' })).toBe(
      refKey({ kind: 'newChat', draft: 'd1' }),
    );
  });
});

describe('setDirty', () => {
  it('marks a tab whose kind is dirty-aware', () => {
    expect(setDirty(newTab(file('a', '/x')), true).dirty).toBe(true);
  });

  it('refuses a kind that has nothing to lose', () => {
    expect(() => setDirty(newTab(chat('a')), true)).toThrow(/cannot be dirty/);
    expect(setDirty(newTab(chat('a')), false).dirty).toBe(false);
  });
});

describe('forStorage', () => {
  it('drops dirty and keeps pendingSeq', () => {
    const t = { ...setDirty(newTab(file('a', '/x')), true), pendingSeq: 4 };
    expect(forStorage(t)).toEqual({ id: t.id, entries: t.entries, at: 0, pendingSeq: 4 });
  });

  it('caps history at the newest entries and re-bases the cursor', () => {
    const t = walked(...Array.from({ length: 40 }, (_, i) => `c${i}`));
    const s = forStorage(t);
    expect(s.entries).toHaveLength(PERSISTED_HISTORY);
    expect(current(s)).toEqual(chat('c39'));
  });

  it('keeps the current entry when the user is far back in a long history', () => {
    const t = { ...walked(...Array.from({ length: 40 }, (_, i) => `c${i}`)), at: 5 };
    const s = forStorage(t);
    expect(s.entries).toHaveLength(PERSISTED_HISTORY);
    expect(current(s)).toEqual(chat('c5'));
  });
});
