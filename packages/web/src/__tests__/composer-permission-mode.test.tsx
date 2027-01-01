// The composer's approval-mode dropdown (spec/14 § Composer — Approval mode):
// the mode this chat's next turn will run under, sitting under the text input
// because it governs the turn about to be sent.
//
// Two properties this file is the guard for. The option text is the SDK's own
// mode id, because that exact string is what reaches the model — a friendlier
// word would mean the user picks one thing and the model is told another. And
// there is no row that clears the mode: a chat always has one (spec/02
// § Permission mode), so every pick sends a `chat.settings` carrying a mode.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentProps } from 'react';
import type { PermissionMode, WireEvent } from '@patch/wire';
import { Composer } from '../components/Composer.js';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { reportAccount } from './presenceHelpers.js';
import { setActiveWs } from '../api/ws.js';

/** The composer always sits inside the app's router (its model control can open a new chat). */
const render = (ui: ComponentProps<typeof MemoryRouter>['children']) =>
  rtlRender(<MemoryRouter>{ui}</MemoryRouter>);

function fakeWs(sent: WireEvent[]) {
  return { send: (e: WireEvent) => sent.push(e) } as unknown as Parameters<typeof setActiveWs>[0];
}

function seedChat(chatId: string, permissionMode: PermissionMode, running = false): void {
  const row: ChatRow = {
    chatId,
    name: null,
    hostId: 'd1',
    folder: '/work',
    chatStatus: { state: running ? 'running' : 'idle', since: 0 },
    permissionMode,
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
    pendingWake: null,
    todos: [],
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    snoozedUntil: null,
    pendingPermissions: [],
    lastSeq: -1,
    jobId: null,
    model: null,
    effort: null,
  };
  useChatStore.setState((s) => ({ chats: { ...s.chats, [chatId]: row } }));
}

function renderComposer(chatId: string) {
  return render(<Composer chatId={chatId} hostId="d1" onSend={() => {}} />);
}

/** The dropdown itself. */
function select(): HTMLButtonElement {
  return screen.getByTestId('permission-mode') as HTMLButtonElement;
}

/** Open the list and return its option rows. */
function openOptions(): HTMLElement[] {
  fireEvent.click(select());
  return screen.getAllByRole('option');
}

function pick(value: string): void {
  const o = openOptions().find((x) => x.dataset.value === value)!;
  fireEvent.click(o);
}

/** The select's wrapper — the direct child of `.composer-actions` (it carries the custom caret). */
function selectRow(): Element {
  return select().parentElement!;
}

describe('Composer — approval mode', () => {
  let sent: WireEvent[];

  beforeEach(() => {
    window.localStorage.clear();
    useChatStore.setState({ chats: {} });
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportAccount('d1', true);
    useVoiceStore.getState().endNote();
    sent = [];
    setActiveWs(fakeWs(sent));
  });
  afterEach(() => {
    cleanup();
    setActiveWs(null);
  });

  it('sits inside the composer, in the action row under the text input', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    const actions = screen.getByTestId('composer').querySelector('.composer-actions');
    expect(actions).not.toBeNull();
    expect(actions!.contains(select())).toBe(true);
  });

  // Document order across the row's groups (tools, settings, end).
  const before = (a: Element, b: Element): boolean =>
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  it('follows the utility buttons and still leaves send last in the row', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    const actions = screen.getByTestId('composer').querySelector('.composer-actions')!;
    expect(before(screen.getByTestId('composer-add-btn'), selectRow())).toBe(true);
    // Dictate sits inside the text field now, not in the action row.
    expect(actions.contains(screen.getByTestId('voice-note-btn'))).toBe(false);
    expect(
      screen
        .getByTestId('composer')
        .querySelector('.composer-input-wrap')!
        .contains(screen.getByTestId('voice-note-btn')),
    ).toBe(true);
    // Send is pinned to the far right (spec/14 § Composer), so the dropdown
    // moving right of the utility buttons must not have overtaken it.
    expect(before(selectRow(), screen.getByTestId('send-btn'))).toBe(true);
    expect(actions.lastElementChild!.lastElementChild).toBe(screen.getByTestId('send-btn'));
  });

  it('sits left of stop (which replaces send) while a turn is running', () => {
    seedChat('c1', 'auto', true);
    render(<Composer chatId="c1" hostId="d1" onSend={() => {}} onStop={() => {}} />);
    const actions = screen.getByTestId('composer').querySelector('.composer-actions')!;
    expect(before(selectRow(), screen.getByTestId('stop-btn'))).toBe(true);
    expect(actions.lastElementChild!.lastElementChild).toBe(screen.getByTestId('stop-btn'));
  });

  it('shows the mode the next turn will use', () => {
    seedChat('c1', 'plan');
    renderComposer('c1');
    expect(select().dataset.value).toBe('plan');
  });

  it('offers exactly the five modes and nothing else', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    const values = openOptions().map((o) => o.dataset.value);
    expect(values).toEqual(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan']);
  });

  it('names each mode by a short word and says what it does', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    const options = openOptions();
    expect(
      options.map((o) => o.querySelector('.model-option-name')!.firstChild!.textContent),
    ).toEqual(['Auto', 'Ask first', 'Allow edits', 'Never ask', 'Plan only']);
    expect(options.map((o) => o.querySelector('.model-option-desc')?.textContent)).toEqual([
      'Asks only when something looks risky',
      'Asks before changing files or running commands',
      'Edits files, asks before running commands',
      'Can delete or overwrite anything',
      'Reads and plans, changes nothing',
    ]);
  });

  it('reads as an icon and the short word, in the danger colour for Never ask', () => {
    seedChat('c1', 'bypassPermissions');
    renderComposer('c1');
    expect(select()).toHaveTextContent('Never ask');
    expect(select().querySelector('svg')).not.toBeNull();
    expect(select().className).toContain('danger');
  });

  it('has no row that clears the mode back to the host default', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    const options = openOptions();
    expect(options.map((o) => o.textContent).join(' ')).not.toMatch(
      /follow|host|default the chat/i,
    );
    expect(options.find((o) => o.dataset.value === 'follow-host')).toBeUndefined();
  });

  it('carries an accessible name — there is no visible label beside it', () => {
    seedChat('c1', 'plan');
    renderComposer('c1');
    expect(screen.getByRole('button', { name: 'Approval mode' })).toBe(select());
    // spec/14 § Copy — no helper text: the tooltip NAMES the control, it does
    // not describe it ("What the agent can do" was a description).
    expect(select().title).toBe('Approval: Plan only');
  });

  it('choosing a mode sends chat.settings carrying it', async () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    pick('plan');
    await vi.waitFor(() =>
      expect(sent).toEqual([{ type: 'chat.settings', chatId: 'c1', permissionMode: 'plan' }]),
    );
  });

  it('every option sends a mode — none of them sends a bare frame', async () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    // Every row but the one already selected changes the mode.
    for (const [n, v] of ['default', 'acceptEdits', 'bypassPermissions', 'plan'].entries()) {
      pick(v);
      await vi.waitFor(() => expect(sent).toHaveLength(n + 1));
    }
    for (const frame of sent) expect('permissionMode' in (frame as object)).toBe(true);
    expect(sent.map((f) => (f as { permissionMode: string }).permissionMode)).toEqual([
      'default',
      'acceptEdits',
      'bypassPermissions',
      'plan',
    ]);
  });

  it('reflects a mode changed on another surface without a remount', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    expect(select().dataset.value).toBe('auto');
    act(() => seedChat('c1', 'bypassPermissions'));
    expect(select().dataset.value).toBe('bypassPermissions');
  });

  it('does not send anything when the control is not touched', () => {
    seedChat('c1', 'auto');
    renderComposer('c1');
    expect(sent).toEqual([]);
  });

  it('is absent on the new-chat placeholder — its setup row above owns the choice', () => {
    renderComposer('new');
    expect(screen.queryByTestId('permission-mode')).toBeNull();
    expect(screen.getByTestId('composer-input')).toBeTruthy();
  });

  it('is present on an existing chat the roster has not reported a mode for', () => {
    renderComposer('c1');
    expect(select()).toBeTruthy();
    expect(select().dataset.value).toBe('');
  });

  it('stays usable while the link is down: the pick is held and read as picked', async () => {
    seedChat('c1', 'auto');
    usePresenceStore.getState().setConnection('connecting');
    renderComposer('c1');
    expect(select().disabled).toBe(false);
    pick('plan');
    await vi.waitFor(() => expect(select().dataset.value).toBe('plan'));
    expect(select().className).toContain('is-pending');
  });
});
