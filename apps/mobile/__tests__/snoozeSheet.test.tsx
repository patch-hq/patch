// The Snooze sheet and the Back state on the phone (spec/04 § Snooze, spec/15
// § Snooze sheet): the one list that snoozes on choosing, its Pick a time and goal
// steps, applying a snooze as one set with a toast and Undo, the project's snoozed
// row on the Chats tab, the returned rows' second lines, and the transcript divider.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  textOf,
  actSync,
  actAsync,
  flushMicrotasks,
} from './testUtils/render';
import { folderGroupKey, snoozeDividerText, type SnoozeRecord } from '@patch/wire';
import type { SnoozeRow } from '@patch/wire/rows';
import { outbox, useChatStore, usePresenceStore } from '@patch/client';
import '../src/stores/pendingRows';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { useUiStore } from '../src/stores/uiStore';
import { SnoozeSheet, useSnoozeSheetStore, showSnoozeSheet } from '../src/components/SnoozeSheet';
import { SnoozeDivider } from '../src/components/SnoozeDivider';
import { ErrorToasts } from '../src/components/ErrorToasts';
import ChatsScreen from '../app/(tabs)/chats';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { seedSettings, putSettings } from './testUtils/settingsFixtures';
import { goalSetFixture } from './testUtils/goalSet';
import { __clearAllMmkv } from './stubs/mmkv';
import { toastText } from './helpers/errorTitle';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { snoozeChatSpy, draftGoalSpy, setGoalSpy } = vi.hoisted(() => ({
  snoozeChatSpy: vi.fn().mockResolvedValue(undefined),
  draftGoalSpy: vi.fn(),
  setGoalSpy: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    draftGoal: draftGoalSpy,
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
  },
}));

type HydrateRow = Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number];
const NOW = new Date(2026, 9, 15, 16, 5).getTime();
const FOLDER = '/home/tom/projects/work';
const WORK = { key: folderGroupKey('h1', FOLDER), hostId: 'h1', folder: FOLDER };

function row(chatId: string, over: Partial<HydrateRow> = {}): HydrateRow {
  return {
    chatId,
    name: chatId,
    folder: FOLDER,
    hostId: 'h1',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 1,
    snoozedUntil: null,
    ...over,
  };
}

const rec = (over: Partial<SnoozeRecord> = {}): SnoozeRecord => ({
  setId: 's1',
  startedAt: NOW - 12 * 3_600_000,
  startSeq: 3,
  until: NOW - 60_000,
  endedAt: NOW - 60_000,
  outcome: { kind: 'none' },
  backCleared: false,
  ...over,
});

beforeEach(() => {
  vi.spyOn(api, 'snoozeChat').mockImplementation(snoozeChatSpy as never);
  vi.spyOn(api, 'setGoal').mockImplementation(setGoalSpy as never);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  __clearAllMmkv();
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  useSnoozeSheetStore.getState().close();
  putSettings(null, { error: null });
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
  resetOutbox();
  mockClientApi({ snoozeChat: snoozeChatSpy });
  snoozeChatSpy.mockClear();
  draftGoalSpy.mockReset();
  setGoalSpy.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

function seedThree(): void {
  useChatStore
    .getState()
    .hydrate([
      row('a', { name: 'Migrate billing', chatStatus: { state: 'running', since: 0 } }),
      row('b', { name: 'Fix checkout', chatStatus: { state: 'running', since: 0 } }),
      row('c', { name: 'Timesheet' }),
    ]);
  useChatStore.getState().applyEvent({
    type: 'chat.state',
    chatId: 'a',
    chatStatus: { state: 'running', since: 0 },
    permissionMode: 'auto',
    lastUpdated: 1,
    status: 'active',
    statusSummary: 'Shadow run, pass 1 of ~4',
    runningSince: NOW - 130 * 60_000,
  } as never);
}

const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props['onPress']());

const type = (r: ReturnType<typeof renderRN>, id: string, text: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props['onChangeText'](text));

const open = (target: Parameters<typeof showSnoozeSheet>[0]): ReturnType<typeof renderRN> => {
  const r = renderRN(<SnoozeSheet />);
  actSync(() => showSnoozeSheet(target));
  return r;
};

describe('the Snooze sheet', () => {
  it('is one list: Until done, the times with their wake, Pick a time — no slider, run box or confirm', () => {
    seedThree();
    const r = open({ kind: 'chat', chatId: 'a' });
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-title')))).toBe('Snooze');
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-subtitle')))).toBe('Migrate billing');
    for (const l of [
      'Until done',
      '30 minutes',
      '1 hour',
      'Tomorrow morning',
      'Next week',
      'Pick a time…',
    ]) {
      expect(hasText(r.root, l)).toBe(true);
    }
    expect(hasText(r.root, 'turns, goals and agents complete')).toBe(true);
    expect(hasText(r.root, 'Snoozed chats run in the background')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('snooze-sheet-preset-1-hour')), '17:05')).toBe(true);
    expect(
      hasText(findHost(r.root, byTestId('snooze-sheet-preset-tomorrow-morning')), 'Fri 09:00'),
    ).toBe(true);
    // 5pm is 5 minutes from "1 hour" at 16:05, so it says the same thing and is hidden.
    expect(findAllHost(r.root, byTestId('snooze-sheet-preset-evening'))).toHaveLength(0);
    for (const gone of ['slider', 'run', 'confirm', 'cancel']) {
      expect(findAllHost(r.root, byTestId(`snooze-sheet-${gone}`))).toHaveLength(0);
    }
  });

  it('choosing a row snoozes at once: absolute time, closed sheet, toast with Undo', async () => {
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-preset-30-minutes');
    expect(useChatStore.getState().chats['c']?.snoozedUntil).toBe(NOW + 30 * 60_000);
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalledWith(
      'c',
      NOW + 30 * 60_000,
      expect.any(String),
      false,
      expect.anything(),
    );
    expect(useSnoozeSheetStore.getState().target).toBeNull();
    const toast = useUiStore.getState().errors.find((e) => e.action?.label === 'Undo');
    expect(toast?.message).toBe('Timesheet snoozed until 16:35');
    expect(toast?.detail).toBeUndefined();
  });

  it('Until done on a chat with a goal snoozes at once with the sentinel', async () => {
    seedThree();
    useChatStore.getState().hydrate([row('a', { name: 'Billing', goalSet: goalSetFixture() })]);
    const r = open({ kind: 'chat', chatId: 'a' });
    press(r, 'snooze-sheet-preset-until-done');
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalledWith(
      'a',
      8_640_000_000_000_000,
      expect.any(String),
      false,
      expect.anything(),
    );
    expect(draftGoalSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['agents running', { runningAgents: 1, backgroundTasks: 1 }],
    ['a turn running', { chatStatus: { state: 'running' as const, since: 0 } }],
  ])(
    'Until done on a chat with %s and no goal snoozes at once without drafting one',
    async (_n, over) => {
      seedThree();
      useChatStore.getState().hydrate([row('a', { name: 'Billing', ...over })]);
      const r = open({ kind: 'chat', chatId: 'a' });
      press(r, 'snooze-sheet-preset-until-done');
      await actAsync(flushMicrotasks);
      expect(snoozeChatSpy).toHaveBeenCalledWith(
        'a',
        8_640_000_000_000_000,
        expect.any(String),
        false,
        expect.anything(),
      );
      expect(draftGoalSpy).not.toHaveBeenCalled();
    },
  );

  it('Until done on an idle chat with no goal opens the goal step: drafting, edit, goal set, then snoozed', async () => {
    seedSettings();
    let finish!: (v: { goal: string }) => void;
    draftGoalSpy.mockReturnValue(new Promise((res) => (finish = res)));
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-preset-until-done');
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-title')))).toBe('Set goal to snooze');
    expect(hasText(r.root, 'writing a goal…')).toBe(true);
    expect(queryHost(r.root, byTestId('goal-confirm'))).toBeNull();
    expect(draftGoalSpy).toHaveBeenCalledWith('c');
    await actAsync(async () => finish({ goal: 'Finish the billing migration' }));
    expect(findHost(r.root, byTestId('goal-text')).props['value']).toBe(
      'Finish the billing migration',
    );
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Set goal and snooze');
    type(r, 'goal-text', 'Ship it');
    press(r, 'goal-confirm');
    await actAsync(flushMicrotasks);
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalled();
    expect(setGoalSpy).toHaveBeenCalledWith(
      'c',
      expect.objectContaining({
        goals: [expect.objectContaining({ kind: 'prose', text: 'Ship it' })],
      }),
    );
    expect(setGoalSpy.mock.invocationCallOrder[0]!).toBeLessThan(
      snoozeChatSpy.mock.invocationCallOrder[0]!,
    );
  });

  it('does not snooze when the goal is refused', async () => {
    seedSettings();
    draftGoalSpy.mockResolvedValue({ goal: 'g' });
    setGoalSpy.mockRejectedValueOnce(new Error('no'));
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-preset-until-done');
    await actAsync(flushMicrotasks);
    expect(findHost(r.root, byTestId('goal-text')).props['value']).toBe('g');
    press(r, 'goal-confirm');
    await actAsync(flushMicrotasks);
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('no'))).toBe(true);
    expect(snoozeChatSpy).not.toHaveBeenCalled();
    expect(useChatStore.getState().chats['c']?.goalSet ?? null).toBeNull();
  });

  it("wakes at the account's snooze morning hour", async () => {
    const data = seedSettings();
    putSettings({ ...data, preferences: { ...data.preferences, snoozeMorningHour: 7 } });
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    expect(
      hasText(findHost(r.root, byTestId('snooze-sheet-preset-tomorrow-morning')), 'Fri 07:00'),
    ).toBe(true);
    press(r, 'snooze-sheet-preset-tomorrow-morning');
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalledWith(
      'c',
      new Date(2026, 9, 16, 7, 0, 0, 0).getTime(),
      expect.any(String),
      false,
      expect.anything(),
    );
  });

  it('the cog closes the sheet and opens Settings → Chats', () => {
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-settings');
    expect(useSnoozeSheetStore.getState().target).toBeNull();
    expect(routerMock.push).toHaveBeenCalledWith('/settings/chats');
  });

  it('a project: subtitle names it and its chats; a row snoozes every chat as one set, Undo restores them', async () => {
    seedThree();
    const r = open({ kind: 'project', folder: WORK.folder, hostId: WORK.hostId, name: 'work' });
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-title')))).toBe('Snooze');
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-subtitle')))).toBe('work · 3 chats');
    press(r, 'snooze-sheet-preset-tomorrow-morning');
    const until = new Date(2026, 9, 16, 9, 0).getTime();
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalledTimes(3);
    expect(new Set(snoozeChatSpy.mock.calls.map((c) => c[2])).size).toBe(1);
    expect(snoozeChatSpy.mock.calls.every((c) => c[1] === until)).toBe(true);
    expect(useUiStore.getState().errors.find((e) => e.action?.label === 'Undo')?.message).toBe(
      'work snoozed until Fri 09:00',
    );
    const t = renderRN(<ErrorToasts />);
    snoozeChatSpy.mockClear();
    press(t, 'toast-action');
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalledWith('a', null, undefined, false, expect.anything());
  });

  it('a project Until done goes busy chats first', async () => {
    seedThree();
    const r = open({ kind: 'project', folder: WORK.folder, hostId: WORK.hostId, name: 'work' });
    press(r, 'snooze-sheet-preset-until-done');
    await actAsync(flushMicrotasks);
    expect(snoozeChatSpy).toHaveBeenCalledTimes(3);
    expect(snoozeChatSpy.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
    expect(snoozeChatSpy.mock.calls.map((c) => c[3])).toEqual([true, true, true]);
  });

  it('a refused snooze stays as a change that was not sent, without a toast', async () => {
    snoozeChatSpy.mockRejectedValueOnce(new Error('refused'));
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-preset-1-hour');
    await actAsync(flushMicrotasks);
    expect(outbox.list()[0]?.failure?.message).toBe('refused');
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Snooze failed'))).toBe(
      false,
    );
  });

  it('Pick a time… takes a typed time, refuses a past one, and the back link returns to the list', () => {
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-preset-custom');
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-title')))).toBe('Pick a time');
    type(r, 'snooze-sheet-custom-input', '2001-01-01 09:00');
    press(r, 'snooze-sheet-custom-submit');
    expect(snoozeChatSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.some((e) => /future/.test(toastText(e)))).toBe(true);
    type(r, 'snooze-sheet-custom-input', '2099-01-02 09:30');
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-custom-submit')))).toBe(
      'Snooze until Fri 2 Jan',
    );
    press(r, 'snooze-sheet-back');
    expect(textOf(findHost(r.root, byTestId('snooze-sheet-title')))).toBe('Snooze');
    expect(snoozeChatSpy).not.toHaveBeenCalled();
  });

  it('the scrim closes the sheet and snoozes nothing', () => {
    seedThree();
    const r = open({ kind: 'chat', chatId: 'c' });
    press(r, 'snooze-sheet-scrim');
    expect(useSnoozeSheetStore.getState().target).toBeNull();
    expect(snoozeChatSpy).not.toHaveBeenCalled();
  });
});

describe('the Chats tab', () => {
  it('a project’s snoozed chats leave no line on its card', () => {
    useChatStore
      .getState()
      .hydrate([
        row('a'),
        row('b', { snoozedUntil: NOW + 3_600_000 }),
        row('z', { folder: '/home/tom/projects/other', snoozedUntil: 8_640_000_000_000_000 }),
      ]);
    const r = renderRN(<ChatsScreen />);
    expect(findAllHost(r.root, byTestId(`folder-snoozed-${FOLDER}`))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('folder-snoozed-/home/tom/projects/other'))).toHaveLength(
      0,
    );
  });

  it('a snoozed chat that needs you is in the live list with a quiet line, not in Snoozed', () => {
    useChatStore
      .getState()
      .hydrate([row('a', { snoozedUntil: 8_640_000_000_000_000, snoozeShown: true })]);
    const r = renderRN(<ChatsScreen />);
    expect(textOf(findHost(r.root, byTestId('snooze-state-a')))).toBe('snoozed until done');
    expect(findAllHost(r.root, byTestId(`folder-snoozed-${FOLDER}`))).toHaveLength(0);
  });

  it('the project header carries a clock that opens the project sheet', () => {
    useChatStore.getState().hydrate([row('a')]);
    const r = renderRN(<ChatsScreen />);
    press(r, `folder-snooze-${FOLDER}`);
    expect(useSnoozeSheetStore.getState().target).toEqual({
      kind: 'project',
      folder: WORK.folder,
      hostId: WORK.hostId,
      name: 'work',
    });
  });

  it('each returned row says what happened, with no project pill', () => {
    useChatStore.getState().hydrate([row('a'), row('b'), row('c')]);
    const at = (h: number, m: number): number => new Date(2026, 9, 15, h, m).getTime();
    const give = (chatId: string, r: SnoozeRecord): void =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId,
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'auto',
        lastUpdated: 1,
        status: 'active',
        snoozeRecords: [r],
      } as never);
    give('a', rec({ outcome: { kind: 'finished', at: at(3, 52) } }));
    give('b', rec({ outcome: { kind: 'errored', at: at(21, 14) } }));
    give('c', rec());
    const r = renderRN(<ChatsScreen />);
    expect(textOf(findHost(r.root, byTestId('snooze-back-line-a')))).toBe('finished 03:52');
    expect(textOf(findHost(r.root, byTestId('snooze-back-line-b')))).toBe('error at 21:14');
    expect(findAllHost(r.root, byTestId('snooze-back-line-c'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId(`folder-back-${FOLDER}`))).toHaveLength(0);

    for (const id of ['a', 'b', 'c']) give(id, rec({ backCleared: true }));
    const again = renderRN(<ChatsScreen />);
    expect(findAllHost(again.root, byTestId('snooze-back-line-a'))).toHaveLength(0);
  });
});

describe('transcript divider', () => {
  const returned = rec({
    startedAt: new Date(2026, 9, 14, 19, 42).getTime(),
    until: new Date(2026, 9, 15, 8, 0).getTime(),
    endedAt: new Date(2026, 9, 15, 8, 0).getTime(),
    endSeq: 9,
    endCause: 'time',
    outcome: { kind: 'finished', at: new Date(2026, 9, 15, 3, 52).getTime() },
  });
  const draw = (part: SnoozeRow['part']) =>
    renderRN(
      <SnoozeDivider
        row={{
          kind: 'snooze',
          key: `snooze-${part}`,
          rank: 1,
          record: returned,
          part,
          text: snoozeDividerText(returned, part)!,
        }}
      />,
    );

  it('draws when the snooze ends on the start line', () => {
    expect(textOf(findHost(draw('start').root, byTestId('snooze-divider')))).toContain(
      'Snoozed until Thu 08:00',
    );
  });

  it('draws the cause and outcome on the return line', () => {
    expect(textOf(findHost(draw('return').root, byTestId('snooze-divider')))).toContain(
      'Returned from snooze Thu 08:00 · time ran out · finished 03:52',
    );
  });
});
