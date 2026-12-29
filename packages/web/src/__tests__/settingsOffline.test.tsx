// A setting picked with no connection is the outbox's to hold (spec/12 § Changes on the socket): the control reads
// the pick for as long as the change waits, wherever the person goes meanwhile, and an unsent change reads the
// chat's own value.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { WireEvent } from '@patch/wire';
import { AccountControl, ChatModelControl } from '../components/ChatModelControl.js';
import { EffortControl } from '../components/EffortControl.js';
import {
  type ChatRow,
  changeFrames,
  outbox,
  useChatStore,
  usePresenceStore,
  usePreferencesStore,
  setHostModels,
  resetModelCatalog,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { setActiveWs } from '../api/ws.js';
import { runSlashCommands } from '../lib/slashCommands.js';

vi.mock('../api/rest.js', () => ({
  api: { models: vi.fn(async () => ({ models: [], fetchedAt: '' })) },
}));
vi.mock('../lib/voiceController.js', () => ({ startVoiceCall: vi.fn(async () => {}) }));

const sent: WireEvent[] = [];

function row(overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'default' as const,
    name: 'fix layout',
    folder: '~/projects/foo',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    lastUserActivity: 0,
    readSeq: -1,
    preview: null,
    goalSet: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    pendingPermissions: [],
    lastSeq: 0,
    jobId: null,
    model: 'claude-sonnet-4-6',
    effort: null,
    ...overrides,
  };
}

const seed = (r: ChatRow): void =>
  useChatStore.setState((s) => ({ chats: { ...s.chats, [r.chatId]: r } }));

function mount() {
  return rtlRender(
    <MemoryRouter>
      <ChatModelControl chatId="c1" />
      <EffortControl chatId="c1" />
    </MemoryRouter>,
  );
}
const modelPill = (): string | undefined =>
  screen.getByTestId('chat-model').querySelector('.model-pill-label')?.textContent ?? undefined;
const effortPill = (): HTMLElement => screen.getByTestId('chat-effort');
const flush = async (ms = 0): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const errors = (): number => useUiStore.getState().errors.length;

function pickModel(): void {
  fireEvent.click(screen.getByTestId('chat-model'));
  fireEvent.click(screen.getByTestId('model-option-claude-opus-4-1'));
}
function pickEffort(): void {
  fireEvent.click(effortPill());
  fireEvent.click(screen.getByTestId('effort-option-high'));
}
const goOnline = async (): Promise<void> => {
  act(() => usePresenceStore.setState({ connection: 'connected' }));
  await flush();
};
/** A lane sends in order: each change is answered, then the next goes. */
const answer = async (outcome: 'done' | 'refused'): Promise<void> => {
  const answered = new Set<string>();
  for (let round = 0; round < 3; round++) {
    await act(async () => {
      for (const e of outbox.list()) {
        if (answered.has(e.localId)) continue;
        answered.add(e.localId);
        changeFrames.result(
          outcome === 'done'
            ? { type: 'change.result', id: e.localId, outcome }
            : { type: 'change.result', id: e.localId, outcome, message: 'no' },
        );
      }
      await vi.advanceTimersByTimeAsync(0);
    });
  }
};

describe('settings picked with no connection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    resetModelCatalog();
    setHostModels('d1', {
      status: 'ready',
      models: [
        { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
        { id: 'claude-opus-4-1', label: 'Opus 4.1' },
      ],
    });
    changeFrames.takesChanges(true);
    usePresenceStore.setState({ connection: 'connecting' });
    setActiveWs({ send: (e: WireEvent) => void sent.push(e) } as never);
    seed(row());
  });
  afterEach(() => {
    cleanup();
    for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
    changeFrames.takesChanges(false);
    changeFrames.dropped();
    usePresenceStore.setState({ connection: 'connected' });
    setActiveWs(null);
    resetModelCatalog();
    vi.useRealTimers();
  });

  it('keeps the model and the effort as picked, past the confirm timeout, with no error', async () => {
    mount();
    pickModel();
    pickEffort();
    await flush(60_000);
    expect(modelPill()).toBe('Opus 4.1');
    expect(screen.getByTestId('chat-model').className).toContain('is-pending');
    expect(effortPill().className).toContain('is-pending');
    expect(effortPill().title).toBe('Thinking effort: High');
    expect(errors()).toBe(0);
    expect(sent).toEqual([]);
  });

  it('keeps them after leaving the chat and coming back', async () => {
    const first = mount();
    pickModel();
    pickEffort();
    first.unmount();
    await flush(60_000);
    mount();
    expect(modelPill()).toBe('Opus 4.1');
    expect(effortPill().title).toBe('Thinking effort: High');
    expect(errors()).toBe(0);
  });

  it('sends them when the link returns, and settles once the host reports them', async () => {
    mount();
    pickModel();
    pickEffort();
    await goOnline();
    await answer('done');
    expect(sent.map((e) => e.type)).toEqual(['change', 'change']);
    expect(modelPill()).toBe('Opus 4.1');
    act(() => seed(row({ model: 'claude-opus-4-1', effort: 'high' })));
    expect(screen.getByTestId('chat-model').className).not.toContain('is-pending');
    expect(effortPill().className).not.toContain('is-pending');
    await flush(60_000);
    expect(errors()).toBe(0);
  });

  it('reads the chat’s real value when the server refuses', async () => {
    mount();
    pickModel();
    pickEffort();
    await goOnline();
    await answer('refused');
    expect(modelPill()).toBe('Sonnet 4.6');
    expect(effortPill().title).toBe('Thinking effort: the model decides');
    expect(outbox.list().every((e) => e.kind === 'change')).toBe(true);
    expect(outbox.list()).toHaveLength(2);
  });

  it('/model and /effort read the same way as the controls, and can go back to the real value', async () => {
    mount();
    const ctx = { chatId: 'c1', row: row(), ws: {} as never, send: vi.fn() };
    act(() => void runSlashCommands('/effort high', ctx));
    act(() => void runSlashCommands('/model opus', ctx));
    await flush(60_000);
    expect(effortPill().title).toBe('Thinking effort: High');
    expect(modelPill()).toBe('Opus 4.1');
    // Back to what the chat really has: the pick is replaced, not dropped as "already so".
    act(() => void runSlashCommands('/model sonnet', ctx));
    act(() => void runSlashCommands('/effort', ctx));
    await flush();
    expect(modelPill()).toBe('Sonnet 4.6');
    expect(effortPill().title).toBe('Thinking effort: the model decides');
    expect(errors()).toBe(0);
  });

  it('a pick back to the chat’s real model replaces the held one instead of being dropped', async () => {
    mount();
    pickModel();
    fireEvent.click(screen.getByTestId('chat-model'));
    fireEvent.click(screen.getByTestId('model-option-claude-sonnet-4-6'));
    await flush();
    const held = outbox.list().filter((e) => e.kind === 'change' && e.name === 'chat.model');
    expect(held.map((e) => (e.kind === 'change' ? e.body : null))).toEqual([
      { chatId: 'c1', model: 'claude-sonnet-4-6' },
    ]);
  });

  it('a pick back to the chat’s real account replaces the held one instead of being dropped', async () => {
    const mk = (id: string, label: string) => ({ id, label, connected: true });
    usePreferencesStore.setState({
      shared: { secrets: { claude: [mk('a1', 'Default'), mk('a2', 'work')], codex: [] } },
    } as never);
    rtlRender(<AccountControl chatId="c1" />);
    const choose = (name: RegExp): void => {
      fireEvent.click(screen.getByTestId('chat-account'));
      fireEvent.click(screen.getAllByRole('option').find((o) => name.test(o.textContent ?? ''))!);
    };
    choose(/^work/);
    choose(/^Automatic/);
    await flush();
    const held = outbox.list().filter((e) => e.kind === 'change' && e.name === 'chat.account');
    expect(held.map((e) => (e.kind === 'change' ? e.body : null))).toEqual([
      { chatId: 'c1', preferredAccountId: null },
    ]);
  });
});
