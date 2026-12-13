// Snooze from the chat bar (spec/14 § Chat panel header → Snooze, spec/04
// § Snooze) — patch/todo.md: "ability to snooze a chat for 2, 5, 30, 1 hour,
// 1 day, next week or custom amount of time, like in gmail".
//
// The header's Snooze row opens the Snooze sheet. Choosing a row snoozes at
// once: the wake time is an ABSOLUTE timestamp, optimistically stamped on the row
// and POSTed; failure reverts and toasts (NO FALLBACK). On a snoozed chat the row
// is a direct Unsnooze.

import { goalSetOf } from './goalFixtures.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { JSX } from 'react';
import { render as rtlRender, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ChatBar } from '../components/ChatBar.js';
import { SnoozeSheet } from '../components/SnoozeSheet.js';
import type { ChatRow } from '../stores/types.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusedRef } from '../model/select.js';
import { api } from '../api/rest.js';
import { chat, single } from './layoutFixtures.js';

vi.mock('../api/rest.js', () => ({
  api: {
    deleteChat: vi.fn(),
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    pinChat: vi.fn(),
    snoozeChat: vi.fn(async () => undefined),
    draftGoal: vi.fn(),
    setGoal: vi.fn(async () => undefined),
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
    vi.mocked(api.snoozeChat)
      .mockReset()
      .mockResolvedValue(undefined as never);
    vi.mocked(api.setGoal)
      .mockReset()
      .mockResolvedValue(undefined as never);
    vi.mocked(api.draftGoal).mockReset();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('is one list — Until done, the times, Pick a time — with no slider, run panel or confirm', () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    const sheet = screen.getByTestId('snooze-sheet');
    for (const label of [
      'Until done',
      '30 minutes',
      '1 hour',
      'Tomorrow morning',
      'Next week',
      'Pick a time…',
    ]) {
      expect(sheet).toHaveTextContent(label);
    }
    expect(sheet).toHaveTextContent('turns, goals and agents complete');
    expect(sheet).toHaveTextContent('Snoozed chats run in the background');
    expect(screen.getByTestId('snooze-sheet-subtitle')).toHaveTextContent('fix layout');
    for (const gone of ['slider-row', 'run', 'confirm', 'cancel']) {
      expect(screen.queryByTestId(`snooze-sheet-${gone}`)).toBeNull();
    }
  });

  it('choosing "1 hour" posts an absolute now+1h, stamps the row, closes and toasts with Undo', async () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('1-hour');
    await waitFor(() =>
      expect(api.snoozeChat).toHaveBeenCalledWith('c1', NOW + 3_600_000, expect.any(String), false),
    );
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(NOW + 3_600_000);
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    const toast = useUiStore.getState().errors[0]!;
    expect(toast.message).toMatch(/^fix layout snoozed until /);
    expect(toast.detail).toBeNull();
    toast.action!.run();
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBeNull();
    await waitFor(() =>
      expect(vi.mocked(api.snoozeChat).mock.lastCall?.slice(0, 2)).toEqual(['c1', null]),
    );
  });

  it("offers the account's morning hour and wakes at it", async () => {
    usePreferencesStore.getState().set({ ...DEFAULT_PREFERENCES, snoozeMorningHour: 7 });
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 7, 25, 12, 0, 0).getTime());
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('tomorrow-morning');
    await waitFor(() =>
      expect(api.snoozeChat).toHaveBeenCalledWith(
        'c1',
        new Date(2026, 7, 26, 7, 0, 0, 0).getTime(),
        expect.any(String),
        false,
      ),
    );
    usePreferencesStore.getState().set(DEFAULT_PREFERENCES);
  });

  it('hides This evening once the evening hour has passed', () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 7, 25, 18, 30, 0).getTime());
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    expect(screen.queryByTestId('snooze-sheet-preset-evening')).toBeNull();
  });

  it('Until done on a chat with a goal snoozes at once; the host waits for the sentinel', async () => {
    seed(row({ goalSet: goalSetOf('ship it') }));
    render(<ChatBar row={row({ goalSet: goalSetOf('ship it') })} />);
    open();
    pick('until-done');
    await waitFor(() =>
      expect(api.snoozeChat).toHaveBeenCalledWith(
        'c1',
        8_640_000_000_000_000,
        expect.any(String),
        false,
      ),
    );
    expect(useUiStore.getState().errors[0]!.message).toBe('fix layout snoozed until done');
  });

  it('Until done on a chat with nothing to wait on opens the goal step: draft, edit, set the goal, then snooze', async () => {
    let finish!: (v: { goal: string }) => void;
    vi.mocked(api.draftGoal).mockReturnValue(new Promise((r) => (finish = r)) as never);
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('until-done');
    expect(screen.getByTestId('snooze-sheet-title')).toHaveTextContent('Set goal to snooze');
    expect(screen.getByTestId('snooze-goal-drafting')).toBeInTheDocument();
    expect(screen.queryByTestId('goal-editor')).toBeNull();
    finish({ goal: 'Finish the billing migration' });
    const box = (await screen.findByTestId('goal-text')) as HTMLTextAreaElement;
    expect(box).toHaveValue('Finish the billing migration');
    expect(screen.getByTestId('goal-confirm')).toHaveTextContent('Set goal and snooze');
    fireEvent.change(box, { target: { value: 'Ship the billing migration' } });
    fireEvent.click(screen.getByTestId('goal-confirm'));
    await waitFor(() => expect(api.snoozeChat).toHaveBeenCalled());
    expect(api.setGoal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        goals: [expect.objectContaining({ kind: 'prose', text: 'Ship the billing migration' })],
      }),
    );
    expect(vi.mocked(api.setGoal).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(api.snoozeChat).mock.invocationCallOrder[0]!,
    );
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
  });

  it('the header menu shortcut opens the sheet; Until done goes to the goal step and back returns to the list', async () => {
    vi.mocked(api.draftGoal).mockResolvedValue({ goal: 'g' } as never);
    seed(row());
    render(<ChatBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-snooze-until-done'));
    expect(screen.getByTestId('snooze-sheet-title')).toHaveTextContent('Snooze');
    expect(api.draftGoal).not.toHaveBeenCalled();
    pick('until-done');
    expect(screen.getByTestId('snooze-sheet-title')).toHaveTextContent('Set goal to snooze');
    expect(api.snoozeChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('snooze-sheet-back'));
    expect(screen.getByTestId('snooze-sheet-title')).toHaveTextContent('Snooze');
  });

  it('cancelling the goal step closes the sheet without snoozing', async () => {
    vi.mocked(api.draftGoal).mockResolvedValue({ goal: 'g' } as never);
    seed(row());
    render(<ChatBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-snooze-until-done'));
    pick('until-done');
    await waitFor(() => expect(screen.getByTestId('goal-text')).toHaveValue('g'));
    fireEvent.click(screen.getByTestId('goal-cancel'));
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    expect(api.snoozeChat).not.toHaveBeenCalled();
  });

  it('does not snooze when the goal is refused, and says so', async () => {
    vi.mocked(api.draftGoal).mockResolvedValue({ goal: 'g' } as never);
    vi.mocked(api.setGoal).mockRejectedValue(new Error('no') as never);
    seed(row());
    render(<ChatBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-snooze-until-done'));
    pick('until-done');
    await waitFor(() => expect(screen.getByTestId('goal-text')).toHaveValue('g'));
    fireEvent.click(screen.getByTestId('goal-confirm'));
    await waitFor(() =>
      expect(useUiStore.getState().errors.filter((e) => e.level === 'error')).toHaveLength(1),
    );
    expect(api.snoozeChat).not.toHaveBeenCalled();
    expect(useChatStore.getState().chats['c1']?.goalSet).toBeNull();
  });

  it('a failed drafting returns to the list with a toast', async () => {
    vi.mocked(api.draftGoal).mockRejectedValue(new Error('nope') as never);
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('until-done');
    await waitFor(() =>
      expect(screen.getByTestId('snooze-sheet-title')).toHaveTextContent('Snooze'),
    );
    expect(useUiStore.getState().errors.filter((e) => e.level === 'error')).toHaveLength(1);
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
    await waitFor(() => expect(api.snoozeChat).toHaveBeenCalledTimes(1));
    const [, until] = vi.mocked(api.snoozeChat).mock.calls[0]!;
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
    expect(api.snoozeChat).not.toHaveBeenCalled();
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
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(null);
  });

  it('a failed snooze reverts the row and toasts', async () => {
    vi.mocked(api.snoozeChat).mockRejectedValue(new Error('boom') as never);
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    pick('1-hour');
    await waitFor(() =>
      expect(useUiStore.getState().errors.filter((e) => e.level === 'error').length).toBe(1),
    );
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(null);
  });

  it('Esc and the scrim close the sheet without snoozing', () => {
    seed(row());
    render(<ChatBar row={row()} />);
    open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    open();
    fireEvent.click(screen.getByTestId('snooze-sheet-scrim'));
    expect(screen.queryByTestId('snooze-sheet')).toBeNull();
    expect(api.snoozeChat).not.toHaveBeenCalled();
  });

  it('special threads cannot be snoozed', () => {
    const r = row({ chatId: 'thread_manager' });
    seed(r);
    render(<ChatBar row={r} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.queryByTestId('head-menu-snooze')).toBeNull();
  });
});
