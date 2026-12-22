// The "About this chat" tier (spec/15 § Chat detail → Status): wake, snooze, parent chat, job and
// provider context, each one chip on the strip and one row in the sheet.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react-test-renderer';
import {
  renderRN,
  queryHost,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  textOf,
  actSync,
  actAsync,
  flush,
} from './testUtils/render';
import { outbox, useChatStore, usePresenceStore, type SettingsResponse } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock } from './stubs/expo-router';
import { openRow, openSheet } from './testUtils/status';
import { putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import '../src/stores/pendingRows';

const apiMocks = vi.hoisted(() => ({
  setLoop: vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined),
  snoozeChat: vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined),
  getJob: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ id: 'j_bus', name: 'bus check' })),
  getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
}));
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

const { ChatStatus } = await import('../src/components/chat/status/ChatStatus');
const { useChatStatus } = await import('../src/components/chat/status/useChatStatus');

const NOW = 1_800_000_000_000;

function Harness(): React.ReactElement {
  const row = useChatStore((s) => s.chats['c1']);
  const status = useChatStatus('c1', row, () => {});
  return <ChatStatus chatId="c1" status={status} />;
}

function seed(extra: Record<string, unknown> = {}): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'bus watch',
      hostId: 'd1',
      folder: '~/f',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'bypassPermissions',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 0,
      ...extra,
    },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetOutbox();
  mockClientApi({ snoozeChat: apiMocks.snoozeChat });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('wake', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('no icon without a pending wake', () => {
    seed();
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-chip-wake'))).toBeNull();
  });

  it('the row shows the message and a live countdown, and reads "now" once overdue', () => {
    seed({ pendingWake: { message: 'nag about bed', fireAt: NOW + 2 * 60_000 + 5_000 } });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-wake')), 'nag about bed')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('status-wake')), 'in 2m 5s')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(hasText(findHost(r.root, byTestId('status-wake')), 'in 1m 59s')).toBe(true);
    seed({ pendingWake: { message: 'overdue', fireAt: NOW - 1_000 } });
    const late = renderRN(<Harness />);
    openSheet(late);
    expect(hasText(findHost(late.root, byTestId('status-wake')), 'now')).toBe(true);
  });

  it('warns when the chat is paused on a limit, naming the limit and when it comes back', () => {
    seed({
      pendingWake: { message: 'check', fireAt: NOW + 9 * 60_000 },
      chatStatus: { state: 'paused', reason: 'session', resetsAt: NOW + 3_600_000, since: 0 },
    });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(textOf(findHost(r.root, byTestId('status-wake')))).toMatch(
      /in 9m · paused · waiting for credit · resumes /,
    );
  });

  it('the full message opens on tap; a one-shot wake is read-only there', () => {
    const long = 'check whether the bus has left and report back with the platform number';
    seed({ pendingWake: { message: long, fireAt: NOW + 60_000 } });
    const r = renderRN(<Harness />);
    openRow(r, 'status-wake');
    expect(textOf(findHost(r.root, byTestId('wake-modal-message')))).toBe(long);
    expect(queryHost(r.root, byTestId('wake-modal-input'))).toBeNull();
  });

  it('a loop is editable and saves by re-arming at the same interval', async () => {
    seed({ pendingWake: { message: 'poll', fireAt: NOW + 60_000, every: 600_000 } });
    const r = renderRN(<Harness />);
    openRow(r, 'status-wake');
    expect(findHost(r.root, byTestId('wake-modal-input')).props.value).toBe('poll');
    actSync(() =>
      findHost(r.root, byTestId('wake-modal-input')).props.onChangeText('poll the bus times'),
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('wake-modal-save')).props.onPress();
    });
    expect(apiMocks.setLoop).toHaveBeenCalledWith('c1', {
      message: 'poll the bus times',
      every: 600,
    });
  });

  it('a refused save says so', async () => {
    apiMocks.setLoop.mockRejectedValueOnce(new Error('nope'));
    seed({ pendingWake: { message: 'poll', fireAt: NOW + 60_000, every: 600_000 } });
    const r = renderRN(<Harness />);
    openRow(r, 'status-wake');
    actSync(() => findHost(r.root, byTestId('wake-modal-input')).props.onChangeText('x'));
    await actAsync(async () => {
      findHost(r.root, byTestId('wake-modal-save')).props.onPress();
    });
    expect(useUiStore.getState().errors.length).toBe(1);
  });

  it('Cancel wake clears a one-shot; Stop loop stops a loop', async () => {
    seed({ pendingWake: { message: 'check', fireAt: NOW + 60_000 } });
    const r = renderRN(<Harness />);
    openRow(r, 'status-wake');
    expect(hasText(findHost(r.root, byTestId('status-wake-cancel')), 'Cancel wake')).toBe(true);
    await actAsync(async () => {
      findHost(r.root, byTestId('status-wake-cancel')).props.onPress();
    });
    expect(apiMocks.setLoop).toHaveBeenCalledWith('c1', null);

    seed({ pendingWake: { message: 'poll', fireAt: NOW + 60_000, every: 600_000 } });
    const loop = renderRN(<Harness />);
    openRow(loop, 'status-wake');
    expect(hasText(findHost(loop.root, byTestId('status-wake-cancel')), 'Stop loop')).toBe(true);
  });

  it('a refused cancel says so', async () => {
    apiMocks.setLoop.mockRejectedValueOnce(new Error('nope'));
    seed({ pendingWake: { message: 'check', fireAt: NOW + 60_000 } });
    const r = renderRN(<Harness />);
    openRow(r, 'status-wake');
    await actAsync(async () => {
      findHost(r.root, byTestId('status-wake-cancel')).props.onPress();
    });
    expect(useUiStore.getState().errors.length).toBe(1);
  });
});

describe('snoozed', () => {
  it('is quiet when not snoozed, or once the wake time has passed (derived from the clock)', () => {
    seed();
    const none = renderRN(<Harness />);
    expect(queryHost(none.root, byTestId('status-chip-snoozed'))).toBeNull();
    seed({ snoozedUntil: Date.now() - 1 });
    const past = renderRN(<Harness />);
    expect(queryHost(past.root, byTestId('status-chip-snoozed'))).toBeNull();
  });

  it('names the wake time; Unsnooze asks the server', async () => {
    seed({ snoozedUntil: Date.now() + 60 * 60_000 });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-snoozed')), 'Snoozed until')).toBe(true);
    actSync(() => findHost(r.root, byTestId('status-snoozed-unsnooze')).props.onPress());
    await vi.waitFor(() =>
      expect(apiMocks.snoozeChat).toHaveBeenCalledWith(
        'c1',
        null,
        undefined,
        false,
        expect.anything(),
      ),
    );
  });

  it('a refused unsnooze stays in the outbox as not sent and raises no toast', async () => {
    apiMocks.snoozeChat.mockRejectedValueOnce(new Error('boom'));
    const wake = Date.now() + 60_000;
    seed({ snoozedUntil: wake });
    const r = renderRN(<Harness />);
    openSheet(r);
    actSync(() => findHost(r.root, byTestId('status-snoozed-unsnooze')).props.onPress());
    await vi.waitFor(() => {
      expect(outbox.list()[0]?.failure?.detail).toContain('boom');
    });
    expect(useUiStore.getState().errors).toEqual([]);
  });
});

describe('parent chat', () => {
  beforeEach(() => {
    useChatStore.setState((s) => ({
      chats: { ...s.chats, p1: { chatId: 'p1', name: 'planner' } as never },
    }));
  });

  it('nothing for a chat no other chat launched', () => {
    seed();
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-chip-parent'))).toBeNull();
  });

  it('names the launching chat and opens it, leaving the sheet', () => {
    seed({ parentChatId: 'p1' });
    useChatStore.setState((s) => ({
      chats: { ...s.chats, p1: { chatId: 'p1', name: 'planner' } as never },
    }));
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-parent')), 'Started by "planner" chat')).toBe(
      true,
    );
    actSync(() => findHost(r.root, byTestId('status-parent-open')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/chats/p1');
    expect(queryHost(r.root, byTestId('status-sheet'))).toBeNull();
  });

  it('still shows when the parent is unknown to this device, using the spawn frame name if it has one', () => {
    seed({ parentChatId: 'gone' });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-parent')), 'Started by another chat')).toBe(
      true,
    );
    seed({ parentChatId: 'gone', parentChatName: 'builder' });
    const named = renderRN(<Harness />);
    openSheet(named);
    expect(
      hasText(findHost(named.root, byTestId('status-parent')), 'Started by "builder" chat'),
    ).toBe(true);
  });
});

describe('job that created the chat', () => {
  it('nothing for a chat no job created', () => {
    seed();
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-chip-job'))).toBeNull();
  });

  it('names the job and opens it', async () => {
    seed({ jobId: 'j_bus' });
    const r = renderRN(<Harness />);
    await flush();
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-job')), 'Run by "bus check" job')).toBe(true);
    actSync(() => findHost(r.root, byTestId('status-job-open')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/settings/job-editor?id=j_bus');
  });

  it('says so when the job cannot be loaded', async () => {
    apiMocks.getJob.mockRejectedValue(new Error('gone'));
    seed({ jobId: 'j_bus' });
    const r = renderRN(<Harness />);
    await flush();
    expect(
      hasText(findHost(r.root, byTestId('status-job-error')), 'Failed to load job: gone'),
    ).toBe(true);
  });
});

describe('provider context', () => {
  function provider(seq: number, providerType: string, label: string, text: string): void {
    useChatStore
      .getState()
      .applyEvent({ type: 'chat.provider_context', chatId: 'c1', seq, providerType, label, text });
  }
  function verbosity(v: 'off' | 'summary' | 'full'): void {
    putSettings({ preferences: { providerContextVerbosity: v } } as unknown as SettingsResponse);
  }
  beforeEach(() => {
    seed();
    provider(1, 'model', 'Model', 'You are powered by Sonnet 5.');
    provider(2, 'total_tokens_reminder', 'Tokens remaining', '900 tokens left');
    provider(3, 'total_tokens_reminder', 'Tokens remaining', '800 tokens left');
  });

  it('one row per category in first-seen order, counting repeats, collapsed by default', () => {
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('status-chip-context')), '2')).toBe(true);
    openRow(r, 'status-context');
    const summaries = findAllHost(r.root, byTestId('provider-context-summary'));
    expect(summaries).toHaveLength(2);
    expect(hasText(summaries[0]!, 'Model')).toBe(true);
    expect(hasText(summaries[1]!, 'Tokens remaining ×2')).toBe(true);
    expect(queryHost(r.root, byTestId('provider-context-detail'))).toBeNull();
    actSync(() => summaries[1]!.props.onPress());
    expect(hasText(findHost(r.root, byTestId('provider-context-detail')), '800 tokens left')).toBe(
      true,
    );
  });

  it('nothing on a chat that has received none', () => {
    useChatStore.getState()._reset();
    seed();
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-chip-context'))).toBeNull();
  });

  it('off hides it; full opens every row and a tap still closes one', () => {
    verbosity('off');
    const off = renderRN(<Harness />);
    expect(queryHost(off.root, byTestId('status-chip-context'))).toBeNull();
    off.unmount();
    verbosity('full');
    const full = renderRN(<Harness />);
    openRow(full, 'status-context');
    expect(findAllHost(full.root, byTestId('provider-context-detail'))).toHaveLength(2);
    actSync(() => findAllHost(full.root, byTestId('provider-context-summary'))[0]!.props.onPress());
    expect(findAllHost(full.root, byTestId('provider-context-detail'))).toHaveLength(1);
  });
});
