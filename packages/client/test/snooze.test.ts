import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, errorCopy } from '@patch/wire';
import {
  api,
  chatsInProject,
  chooseSnooze,
  describeSnoozeTarget,
  isSnoozed,
  parseCustomSnooze,
  snoozeDeps,
  snoozeTargetRows,
  submitCustomSnooze,
  useSnoozeChoices,
  usePreferencesStore,
  type ChatRow,
} from '../src/index.js';
import { toasts } from './memory.js';

const row = (chatId: string, extra: Partial<ChatRow> = {}): ChatRow =>
  ({
    chatId,
    folder: '~/p',
    hostId: 'd1',
    status: 'active',
    lastUpdated: 1,
    snoozedUntil: null,
    ...extra,
  }) as ChatRow;
const ids = (rows: ChatRow[]): string[] => rows.map((c) => c.chatId);

describe('chatsInProject: the set a project snooze or archive reaches', () => {
  it('includes pinned and snoozed chats, newest first', () => {
    const all = [
      row('old', { lastUpdated: 100 }),
      row('pin', { pinned: true, lastUpdated: 200 }),
      row('snoozed', { snoozedUntil: Date.now() + 60_000, lastUpdated: 300 }),
    ];
    expect(ids(chatsInProject(all, '~/p', 'd1'))).toEqual(['snoozed', 'pin', 'old']);
  });

  it('leaves archived, deleted and special-thread chats, other folders and other hosts alone', () => {
    const all = [
      row('mine'),
      row('gone', { status: 'archived' }),
      row('binned', { status: 'deleted' }),
      row('thread_manager'),
      row('elsewhere', { folder: '~/other' }),
      row('there', { hostId: 'd2' }),
    ];
    expect(ids(chatsInProject(all, '~/p', 'd1'))).toEqual(['mine']);
  });

  it('breaks a tie on id', () => {
    expect(ids(chatsInProject([row('b'), row('a')], '~/p', 'd1'))).toEqual(['a', 'b']);
  });
});

describe('snooze targets', () => {
  const chats = { a: row('a'), b: row('b'), c: row('c', { folder: '~/other' }) };
  const title = (r: ChatRow): string => `title ${r.chatId}`;

  it('resolves one chat, a set of chats, or a project; unknown ids drop out', () => {
    expect(ids(snoozeTargetRows(chats, { kind: 'chat', chatId: 'a' }))).toEqual(['a']);
    expect(ids(snoozeTargetRows(chats, { kind: 'chats', chatIds: ['b', 'zz', 'c'] }))).toEqual([
      'b',
      'c',
    ]);
    expect(
      ids(snoozeTargetRows(chats, { kind: 'project', folder: '~/p', hostId: 'd1', name: 'p' })),
    ).toEqual(['b', 'a'].sort());
  });

  it('describes what the sheet is snoozing', () => {
    const a = chats.a;
    expect(describeSnoozeTarget({ kind: 'chat', chatId: 'a' }, [a], title)).toEqual({
      name: 'title a',
      subtitle: 'title a',
    });
    expect(describeSnoozeTarget({ kind: 'chat', chatId: 'x' }, [], title)).toEqual({
      name: '',
      subtitle: '',
    });
    expect(describeSnoozeTarget({ kind: 'chats', chatIds: [] }, [a, chats.b], title)).toEqual({
      name: '2 chats',
      subtitle: '2 chats',
    });
    expect(
      describeSnoozeTarget(
        { kind: 'project', folder: '~/p', hostId: 'd1', name: 'proj' },
        [a],
        title,
      ),
    ).toMatchObject({ name: 'proj', subtitle: 'proj · 1 chat' });
  });
});

describe('parseCustomSnooze', () => {
  const now = new Date(2026, 9, 15, 12, 0, 0).getTime();
  it('parses a typed or picker-formatted local date and time', () => {
    const want = new Date(2026, 9, 16, 9, 30).getTime();
    expect(parseCustomSnooze('2026-10-16 09:30', now)).toBe(want);
    expect(parseCustomSnooze('2026-10-16T09:30', now)).toBe(want);
  });
  it('rejects malformed, impossible and past input', () => {
    expect(() => parseCustomSnooze('tomorrow', now)).toThrow(/YYYY-MM-DD/);
    expect(() => parseCustomSnooze('2026-02-31 09:00', now)).toThrow(/does not exist/);
    expect(() => parseCustomSnooze('2026-10-15 11:00', now)).toThrow(/future/);
  });
  it('defaults to the real clock', () => {
    expect(() => parseCustomSnooze('2000-01-01 00:00')).toThrow(/future/);
  });
});

describe('submitCustomSnooze', () => {
  beforeEach(() => toasts.reset());
  it('snoozes to a future time', () => {
    const onPick = vi.fn();
    submitCustomSnooze('2999-01-01 09:00', onPick);
    expect(onPick).toHaveBeenCalledWith(new Date(2999, 0, 1, 9, 0).getTime());
    expect(toasts.errors).toEqual([]);
  });
  it('says a past time is in the past, and anything else needs a time chosen', () => {
    const onPick = vi.fn();
    submitCustomSnooze('2000-01-01 00:00', onPick);
    submitCustomSnooze('tomorrow', onPick);
    expect(onPick).not.toHaveBeenCalled();
    expect(toasts.errors.map((e) => e.title)).toEqual([
      errorCopy.title('timeInPast'),
      errorCopy.title('chooseTime'),
    ]);
  });
});

describe('chooseSnooze', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    toasts.reset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('picks a time as it resolves now', () => {
    const onPick = vi.fn();
    chooseSnooze('1-hour', onPick);
    expect(onPick).toHaveBeenCalledWith(expect.any(Number));
  });

  it('says so when the row is no longer offered', () => {
    const onPick = vi.fn();
    chooseSnooze('gone' as never, onPick);
    expect(onPick).not.toHaveBeenCalled();
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('snoozeDeps', () => {
  it('stores the snooze as a change, with or without a set id, and errors through the toast', async () => {
    const snoozeChat = vi.spyOn(api, 'snoozeChat').mockResolvedValue({} as never);
    toasts.reset();
    const surface = { toast: vi.fn(), leave: vi.fn() };
    const deps = snoozeDeps(surface);
    await deps.request('c1', 5, 's');
    await deps.request('c2', null, undefined);
    await vi.waitFor(() => expect(snoozeChat).toHaveBeenCalledTimes(2));
    expect(snoozeChat).toHaveBeenCalledWith('c1', 5, 's', expect.anything());
    expect(snoozeChat).toHaveBeenCalledWith('c2', null, undefined, expect.anything());
    expect(deps.toast).toBe(surface.toast);
    expect(deps.leave).toBe(surface.leave);
    deps.error('chooseTime' as never, 'why');
    expect(toasts.errors[0]?.opts?.detail).toBe('why');
  });
});

describe('useSnoozeChoices', () => {
  it('offers the rows at the account hours', () => {
    // A Sunday would fold "next week" into "tomorrow morning", so pin a Wednesday.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 10, 0, 0) });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    // A Wednesday: on a Sunday "tomorrow morning" is Monday and swallows "next week".
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 12, 0, 0) });
    let ids: string[] = [];
    const Probe = (): null => {
      ids = useSnoozeChoices().map((c) => c.id);
      return null;
    };
    try {
      act(() => void create(createElement(Probe)));
    } finally {
      vi.useRealTimers();
    }
    expect(ids).not.toContain('until-done');
    expect(ids).toContain('next-week');
    vi.useRealTimers();
  });
});

describe('isSnoozed', () => {
  it('is false when snoozedUntil is null', () => {
    expect(isSnoozed({ snoozedUntil: null }, 1_000)).toBe(false);
  });

  it('is true only while the wake time is still in the future', () => {
    expect(isSnoozed({ snoozedUntil: 2_000 }, 1_000)).toBe(true);
    expect(isSnoozed({ snoozedUntil: 1_000 }, 1_000)).toBe(false);
    expect(isSnoozed({ snoozedUntil: 500 }, 1_000)).toBe(false);
  });

  it('derives from the clock rather than a stored flag, so a lapsed snooze needs no event', () => {
    const row = { snoozedUntil: 5_000 };
    expect(isSnoozed(row, 4_999)).toBe(true);
    // Same row object, later clock — no mutation, no host round-trip.
    expect(isSnoozed(row, 5_001)).toBe(false);
  });
});
