import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, SNOOZE_UNTIL_COMPLETE, errorCopy } from '@patch/wire';
import {
  api,
  chatsInProject,
  chooseSnooze,
  describeSnoozeTarget,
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
      scope: 'chat',
      single: a,
    });
    expect(describeSnoozeTarget({ kind: 'chat', chatId: 'x' }, [], title)).toMatchObject({
      name: '',
      single: null,
    });
    expect(describeSnoozeTarget({ kind: 'chats', chatIds: [] }, [a, chats.b], title)).toMatchObject(
      {
        name: '2 chats',
        subtitle: '2 chats',
        scope: 'set',
        single: null,
      },
    );
    expect(
      describeSnoozeTarget(
        { kind: 'project', folder: '~/p', hostId: 'd1', name: 'proj' },
        [a],
        title,
      ),
    ).toMatchObject({ name: 'proj', subtitle: 'proj · 1 chat', scope: 'set' });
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
    const to = { onPick: vi.fn(), onGoal: vi.fn() };
    chooseSnooze('until-done', row('a', { goalSet: { x: 1 } as never }), to);
    expect(to.onPick).toHaveBeenCalledWith(SNOOZE_UNTIL_COMPLETE);
    expect(to.onGoal).not.toHaveBeenCalled();
  });

  it('asks for a goal first when Until done has nothing to wait on', () => {
    const to = { onPick: vi.fn(), onGoal: vi.fn() };
    chooseSnooze(
      'until-done',
      row('a', { goalSet: null, chatStatus: { state: 'idle', since: 0 } }),
      to,
    );
    expect(to.onGoal).toHaveBeenCalled();
    expect(to.onPick).not.toHaveBeenCalled();
  });

  it('says so when the row is no longer offered', () => {
    const to = { onPick: vi.fn(), onGoal: vi.fn() };
    chooseSnooze('gone' as never, null, to);
    expect(to.onPick).not.toHaveBeenCalled();
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('snoozeDeps', () => {
  it('sends the request and the goal through the shared api, and errors through the toast', async () => {
    const snoozeChat = vi.spyOn(api, 'snoozeChat').mockResolvedValue({} as never);
    const setGoal = vi.spyOn(api, 'setGoal').mockResolvedValue({} as never);
    toasts.reset();
    const surface = { toast: vi.fn(), leave: vi.fn() };
    const deps = snoozeDeps(surface);
    await deps.request('c', 5, 's', true);
    await deps.setGoal('c', [] as never);
    expect(snoozeChat).toHaveBeenCalledWith('c', 5, 's', true);
    expect(setGoal).toHaveBeenCalledWith('c', []);
    expect(deps.toast).toBe(surface.toast);
    expect(deps.leave).toBe(surface.leave);
    deps.error('chooseTime' as never, 'why');
    expect(toasts.errors[0]?.opts?.detail).toBe('why');
  });
});

describe('snoozeDeps without waiting for the set', () => {
  it('stores the snooze as a change, with or without a set id', async () => {
    const snoozeChat = vi.spyOn(api, 'snoozeChat').mockResolvedValue({} as never);
    const deps = snoozeDeps({ toast: vi.fn(), leave: vi.fn() });
    await deps.request('c1', 5, 's', false);
    await deps.request('c2', null, undefined, false);
    await vi.waitFor(() => expect(snoozeChat).toHaveBeenCalledTimes(2));
    expect(snoozeChat).toHaveBeenCalledWith('c1', 5, 's', false, expect.anything());
    expect(snoozeChat).toHaveBeenCalledWith('c2', null, undefined, false, expect.anything());
  });
});

describe('useSnoozeChoices', () => {
  it('offers the rows at the account hours', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    let ids: string[] = [];
    const Probe = (): null => {
      ids = useSnoozeChoices().map((c) => c.id);
      return null;
    };
    act(() => void create(createElement(Probe)));
    expect(ids).toContain('until-done');
    expect(ids).toContain('next-week');
  });
});
