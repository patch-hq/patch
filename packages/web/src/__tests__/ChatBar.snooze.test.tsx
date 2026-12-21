// Snooze from the chat bar (spec/14 § Chat panel header → Snooze, spec/04
// § Snooze) — patch/todo.md: "ability to snooze a chat for 2, 5, 30, 1 hour,
// 1 day, next week or custom amount of time, like in gmail".
//
// The header's Snooze row opens the Snooze sheet. Choosing a row snoozes at
// once: the wake time is an ABSOLUTE timestamp, optimistically stamped on the row
// and POSTed; failure reverts and toasts (NO FALLBACK). On a snoozed chat the row
// is a direct Unsnooze.

import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { JSX } from 'react';
import { render as rtlRender, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ChatBar } from '../components/ChatBar.js';
import { SnoozeSheet } from '../components/SnoozeSheet.js';
import { type ChatRow, useChatStore, usePreferencesStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusedRef } from '../model/select.js';
import { api } from '../api/rest.js';
import { api as clientApi } from '@patch/client';
import { chat, single } from './layoutFixtures.js';

vi.mock('../api/rest.js', () => ({
  api: {
    deleteChat: vi.fn(),
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    pinChat: vi.fn(),
    snoozeChat: vi.fn(async () => undefined),
  },
}));

vi.mock('../lib/voiceController.js', () => ({
  startVoiceCall: vi.fn(async () => {}),
}));

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

function render(ui: JSX.Element): ReturnType<typeof rtlRender> {
  return rtlRender(
    <>
      {ui}
      <SnoozeSheet />
    </>,
  );
}

function row(overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    name: 'fix layout',
    folder: '~/projects/foo',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastUserActivity: 0,
    readSeq: -1,
    preview: null,
    goalSet: null,
    reminder: null,
    pendingWake: null,
    todos: [],
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    pendingPermissions: [],
    lastSeq: 0,
    jobId: null,
    model: null,
    effort: null,
    snoozedUntil: null,
    ...overrides,
  };
}

function seed(r: ChatRow): void {
  useChatStore.setState({ chats: { [r.chatId]: r } });
}

const open = (): void => {
  fireEvent.click(screen.getByTestId('action-more'));
  fireEvent.click(screen.getByTestId('head-menu-snooze'));
};
const pick = (id: string): void =>
  void fireEvent.click(screen.getByTestId(`snooze-sheet-preset-${id}`));
const pad = (n: number): string => String(n).padStart(2, '0');
const dayCell = (ms: number): HTMLElement => {
  const d = new Date(ms);
  return screen.getByTestId(
    `snooze-sheet-custom-input-day-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
  );
};

describe('ChatBar — snooze', () => {
  beforeEach(() => {
    HTMLInputElement.prototype.showPicker = vi.fn();
    useChatStore.getState()._reset();
    useLayoutStore.getState().load(single([chat('c1')]));
    useUiStore.getState().clearToasts();
    useUiStore.getState().closeSnoozeSheet();
    vi.spyOn(clientApi, 'snoozeChat').mockResolvedValue(undefined as never);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('is one list — the times, Pick a time — with no slider, run panel or confirm', () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    const sheet = screen.getByTestId('snooze-sheet');
    for (const label of ['30 minutes', '1 hour', 'Tomorrow morning', 'Next week', 'Pick a time…']) {
      expect(sheet).toHaveTextContent(label);
    }
    expect(sheet).not.toHaveTextContent('Until done');
    expect(sheet).toHaveTextContent('Snoozed chats run in the background');
    expect(screen.getByTestId('snooze-sheet-subtitle')).toHaveTextContent('fix layout');
    for (const gone of ['slider-row', 'run', 'confirm', 'cancel']) {
      expect(screen.queryByTestId(`snooze-sheet-${gone}`)).toBeNull();
    }
  });

  it('choosing "1 hour" posts an absolute now+1h, closes and toasts with Undo', async () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('1-hour');
    await waitFor(() =>
      expect(clientApi.snoozeChat).toHaveBeenCalledWith('c1', NOW + 3_600_000, expect.any(String)),
    );
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    const toast = useUiStore.getState().errors[0]!;
    expect(toast.message).toMatch(/^fix layout snoozed until /);
    expect(toast.detail).toBeNull();
    toast.action!.run();
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBeNull();
    await waitFor(() =>
      expect(vi.mocked(clientApi.snoozeChat).mock.lastCall?.slice(0, 2)).toEqual(['c1', null]),
    );
  });

  it("offers the account's morning hour and wakes at it", async () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, snoozeMorningHour: 7 },
    });
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 7, 25, 12, 0, 0).getTime());
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('tomorrow-morning');
    await waitFor(() =>
      expect(clientApi.snoozeChat).toHaveBeenCalledWith(
        'c1',
        new Date(2026, 7, 26, 7, 0, 0, 0).getTime(),
        expect.any(String),
      ),
    );
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
  });

  it('hides This evening once the evening hour has passed', () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 7, 25, 18, 30, 0).getTime());
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    expect(screen.queryByTestId('snooze-sheet-preset-evening')).toBeNull();
  });

  it('Pick a time… snoozes to the picked date and time with one button naming it', async () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('custom');
    expect(screen.getByTestId('snooze-sheet-title')).toHaveTextContent('Pick a time');
    fireEvent.click(dayCell(NOW + 2 * DAY));
    expect(screen.getByTestId('snooze-sheet-custom-submit')).toHaveTextContent(/^Snooze until /);
    fireEvent.click(screen.getByTestId('snooze-sheet-custom-submit'));
    await waitFor(() => expect(clientApi.snoozeChat).toHaveBeenCalledTimes(1));
    const [, until] = vi.mocked(clientApi.snoozeChat).mock.calls[0]!;
    const offset = (until as number) - (NOW + 2 * DAY);
    expect(offset).toBeGreaterThanOrEqual(3_600_000);
    expect(offset).toBeLessThanOrEqual(3_600_000 + 15 * 60_000);
  });

  it('a past time is refused without posting', async () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('custom');
    fireEvent.click(dayCell(NOW - 2 * DAY));
    fireEvent.click(screen.getByTestId('snooze-sheet-custom-submit'));
    expect(clientApi.snoozeChat).not.toHaveBeenCalled();
    await waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
  });

  it('the cog closes the sheet and asks Settings to open on Chats', () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    fireEvent.click(screen.getByTestId('snooze-sheet-settings'));
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'settings', page: 'chats' });
  });

  it('a snoozed chat’s Snooze row is a direct Unsnooze, with no sheet', async () => {
    const r = row({ snoozedUntil: NOW + 60_000 });
    seed(r);
    render(<ChatBar row={r} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu-snooze')).toHaveTextContent('Unsnooze');
    fireEvent.click(screen.getByTestId('head-menu-snooze'));
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    await waitFor(() => expect(api.snoozeChat).toHaveBeenCalledWith('c1', null));
  });

  it('a failed snooze toasts', async () => {
    vi.mocked(clientApi.snoozeChat).mockRejectedValue(new Error('boom') as never);
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('1-hour');
    await waitFor(() =>
      expect(useUiStore.getState().errors.filter((e) => e.level === 'error').length).toBe(1),
    );
  });

  it('Esc and the scrim close the sheet without snoozing', () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    open();
    fireEvent.click(screen.getByTestId('snooze-sheet-backdrop'));
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    expect(clientApi.snoozeChat).not.toHaveBeenCalled();
  });

  it('special threads cannot be snoozed', () => {
    const r = row({ chatId: 'thread_manager' });
    seed(r);
    render(<ChatBar row={r} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.queryByTestId('head-menu-snooze')).toBeNull();
  });
});
