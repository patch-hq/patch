// G2 keyboard-shortcut wiring (spec/14 ## Keyboard shortcuts). Mounts the
// `useShortcuts` hook with spy handlers and dispatches real KeyboardEvents to
// prove each spec'd chord routes to the right action — with particular focus
// on the chords the G2 task calls out as required: ⌘⇧N, ⌘J, ⌘⇧↑/⌘⇧↓, and the
// shift-disambiguation of ⌘N / ⌘↑ / ⌘↓.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { JSX } from 'react';
import {
  useShortcuts,
  SHORTCUT_TABLE,
  isChatViewPath,
  shortcutScopeLabel,
  type ShortcutHandlers,
} from '../lib/shortcuts.js';
import { DEFAULT_DICTATE_CHORD } from '../lib/dictateChord.js';
import { useUiStore } from '../stores/uiStore.js';
import { onMacKeyboard } from './helpers/macKeyboard.js';

onMacKeyboard();

function makeHandlers(): ShortcutHandlers {
  return {
    onSearch: vi.fn(),
    onNewChat: vi.fn(),
    onNewChatPicker: vi.fn(),
    onJumpOldestUnread: vi.fn(),
    onPrevFolder: vi.fn(),
    onNextFolder: vi.fn(),
    onJumpManager: vi.fn(),
    onArchiveCurrent: vi.fn(),
    onVoiceHoldStart: vi.fn(),
    onVoiceHoldEnd: vi.fn(),
    onGlobalVoiceStart: vi.fn(),
    onGlobalVoiceEnd: vi.fn(),
    onToggleSidebar: vi.fn(),
    onToggleZen: vi.fn(),
    onToggleArchived: vi.fn(),
    onPrevChat: vi.fn(),
    onNextChat: vi.fn(),
    onCheatSheet: vi.fn(),
    onToggleTerminal: vi.fn(),
    onToggleFiles: vi.fn(),
    onQuickOpen: vi.fn(),
    onCaptureScreen: vi.fn(),
    onCloseTab: vi.fn(),
    onPrevTab: vi.fn(),
    onNextTab: vi.fn(),
    onSelectTab: vi.fn(),
    onSplitPane: vi.fn(),
    onBack: vi.fn(),
    onForward: vi.fn(),
  };
}

// Most of this suite exercises chords whose scope doesn't depend on the
// route (app-wide) or that explicitly set `isChatView` themselves — so the
// default here is the common case, a chat view showing.
function Harness({
  handlers,
  isChatView = true,
}: {
  handlers: ShortcutHandlers;
  isChatView?: boolean;
}): JSX.Element {
  useShortcuts(handlers, { isChatView });
  return <div />;
}

function press(init: KeyboardEventInit): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
}

/** Same, but hands back the event so a test can read `defaultPrevented` —
 *  the only way to tell "the app took this chord" from "the app let it
 *  through to the browser". */
function pressEvent(init: KeyboardEventInit): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(ev);
  return ev;
}

let handlers: ShortcutHandlers;

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ dictateChord: DEFAULT_DICTATE_CHORD });
  handlers = makeHandlers();
  render(<Harness handlers={handlers} />);
});

describe('useShortcuts — ⌘F focuses the page search field', () => {
  it('⌘F fires onSearch and preventDefaults when a search field took focus', () => {
    (handlers.onSearch as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const ev = pressEvent({ key: 'f', metaKey: true });
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    // Says which chord, so the global chat search can decline ⌘F.
    expect(handlers.onSearch).toHaveBeenCalledWith('f');
    expect(ev.defaultPrevented).toBe(true);
  });

  it('⌘F does NOT preventDefault when the page has no search field', () => {
    // spec/14 § Reserved OS chords: with nothing to focus the chord must
    // reach the browser so its own find bar still opens.
    (handlers.onSearch as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const ev = pressEvent({ key: 'f', metaKey: true });
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('⌃F is the chord off a Mac', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64');
    (handlers.onSearch as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const ev = pressEvent({ key: 'f', ctrlKey: true });
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('⌘F inside the code editor is left to the editor’s own find widget', () => {
    const host = document.createElement('div');
    host.className = 'cm-editor';
    const ta = document.createElement('textarea');
    host.appendChild(ta);
    document.body.appendChild(host);
    const ev = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'f',
      metaKey: true,
    });
    ta.dispatchEvent(ev);
    host.remove();
    expect(handlers.onSearch).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('a bare F is left alone', () => {
    pressEvent({ key: 'f' });
    expect(handlers.onSearch).not.toHaveBeenCalled();
  });

  it('⌘K still fires onSearch, and takes the chord unconditionally', () => {
    // ⌘K is an app chord, not a reserved one: it is bound everywhere, so it
    // preventDefaults even where onSearch found nothing to focus.
    (handlers.onSearch as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const ev = pressEvent({ key: 'k', metaKey: true });
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    expect(handlers.onSearch).toHaveBeenCalledWith('k');
    expect(ev.defaultPrevented).toBe(true);
  });

  it('is listed in the cheat-sheet table', () => {
    expect(SHORTCUT_TABLE.some((r) => r.keys === '⌘ F')).toBe(true);
  });
});

describe('useShortcuts — G2 required chords', () => {
  it('⌘N opens new chat; ⌘⇧N opens new chat with the folder picker', () => {
    press({ key: 'n', metaKey: true });
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1);
    expect(handlers.onNewChatPicker).not.toHaveBeenCalled();

    press({ key: 'N', metaKey: true, shiftKey: true });
    expect(handlers.onNewChatPicker).toHaveBeenCalledTimes(1);
    // ⌘⇧N must NOT also fire the plain ⌘N handler.
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1);
  });

  it('⌘J jumps to oldest unread', () => {
    press({ key: 'j', metaKey: true });
    expect(handlers.onJumpOldestUnread).toHaveBeenCalledTimes(1);
  });

  it('⌘↑/⌘↓ step chats; ⌘⇧↑/⌘⇧↓ jump folder sections', () => {
    press({ key: 'ArrowUp', metaKey: true });
    press({ key: 'ArrowDown', metaKey: true });
    expect(handlers.onPrevChat).toHaveBeenCalledTimes(1);
    expect(handlers.onNextChat).toHaveBeenCalledTimes(1);
    expect(handlers.onPrevFolder).not.toHaveBeenCalled();
    expect(handlers.onNextFolder).not.toHaveBeenCalled();

    press({ key: 'ArrowUp', metaKey: true, shiftKey: true });
    press({ key: 'ArrowDown', metaKey: true, shiftKey: true });
    expect(handlers.onPrevFolder).toHaveBeenCalledTimes(1);
    expect(handlers.onNextFolder).toHaveBeenCalledTimes(1);
    // Shifted arrows must NOT also step chats.
    expect(handlers.onPrevChat).toHaveBeenCalledTimes(1);
    expect(handlers.onNextChat).toHaveBeenCalledTimes(1);
  });

  it('routes the rest of the core chords', () => {
    press({ key: '?', metaKey: true });
    expect(handlers.onCheatSheet).toHaveBeenCalledTimes(1);
    press({ key: 'k', metaKey: true });
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    press({ key: '/', metaKey: true });
    expect(handlers.onToggleSidebar).toHaveBeenCalledTimes(1);
    press({ key: '.', metaKey: true });
    expect(handlers.onToggleZen).toHaveBeenCalledTimes(1);
    press({ key: 'm', metaKey: true, shiftKey: true });
    expect(handlers.onJumpManager).toHaveBeenCalledTimes(1);
    press({ key: 'å', code: 'KeyA', metaKey: true, altKey: true });
    expect(handlers.onArchiveCurrent).toHaveBeenCalledTimes(1);
    press({ key: 'a', metaKey: true, shiftKey: true });
    expect(handlers.onToggleArchived).toHaveBeenCalledTimes(1);
  });

  it('Ctrl is the platform modifier off a Mac, and ⌘ is not', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64');
    press({ key: 'n', ctrlKey: true });
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1);
    press({ key: 'j', ctrlKey: true });
    expect(handlers.onJumpOldestUnread).toHaveBeenCalledTimes(1);
    press({ key: 'n', metaKey: true });
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1);
  });

  it('on a Mac, Ctrl does not stand in for ⌘', () => {
    press({ key: 'n', ctrlKey: true });
    expect(handlers.onNewChat).not.toHaveBeenCalled();
  });
});

// spec/14 § Panes and tabs — close/switch/split chords.
describe('useShortcuts — panes and tabs chords', () => {
  it('⌘W closes the active tab', () => {
    press({ key: 'w', metaKey: true });
    expect(handlers.onCloseTab).toHaveBeenCalledTimes(1);
  });

  it('⌘W is claimed unconditionally — a reserved chord like ⌘P, not a chat-view one — so it never falls through to the OS and closes the real window', () => {
    cleanup();
    handlers = makeHandlers();
    render(<Harness handlers={handlers} isChatView={false} />);
    const input = document.createElement('input');
    document.body.appendChild(input);
    const ev = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'w',
      metaKey: true,
    });
    input.dispatchEvent(ev);
    expect(handlers.onCloseTab).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
    document.body.removeChild(input);
  });

  it('⌘⌥←/→ switch tabs, and do not also fire plain ⌘←/⌘→ nav or ⌘↑/⌘↓ chat-step', () => {
    press({ key: 'ArrowLeft', metaKey: true, altKey: true });
    press({ key: 'ArrowRight', metaKey: true, altKey: true });
    expect(handlers.onPrevTab).toHaveBeenCalledTimes(1);
    expect(handlers.onNextTab).toHaveBeenCalledTimes(1);
    expect(handlers.onPrevChat).not.toHaveBeenCalled();
    expect(handlers.onNextChat).not.toHaveBeenCalled();
  });

  it('⌘1–⌘8 pick that tab and ⌘9 the last, from a text field too', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    for (const key of ['1', '8', '9']) {
      const ev = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
        metaKey: true,
      });
      input.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(vi.mocked(handlers.onSelectTab).mock.calls).toEqual([[0], [7], [-1]]);
    document.body.removeChild(input);
  });

  it('a tab chord needs ⌘ alone: ⌘⇧1 and ⌘⌥1 are not tab chords', () => {
    press({ key: '!', code: 'Digit1', metaKey: true, shiftKey: true });
    press({ key: '¡', code: 'Digit1', metaKey: true, altKey: true });
    expect(handlers.onSelectTab).not.toHaveBeenCalled();
  });

  it('⌘\\ splits the active pane', () => {
    press({ key: '\\', metaKey: true });
    expect(handlers.onSplitPane).toHaveBeenCalledTimes(1);
  });

  it('all three are listed in the cheat-sheet table', () => {
    expect(SHORTCUT_TABLE.some((r) => r.keys === '⌘ W')).toBe(true);
    expect(SHORTCUT_TABLE.some((r) => r.keys === '⌘ ⌥ ← / ⌘ ⌥ →')).toBe(true);
    expect(SHORTCUT_TABLE.some((r) => r.keys === '⌘ \\')).toBe(true);
  });
});

// spec/14 § Discoverability — the chat-list chords fire only while a chat
// view is showing (Jobs, the job editor, Settings and the file editor get
// nothing special from them), and a text field keeps its native keys.
describe('useShortcuts — chat-view scope', () => {
  function fire(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
    const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(ev);
    return ev;
  }

  /** Tears down the default (isChatView: true) render from `beforeEach` and
   *  replaces it with one carrying the scope this test needs — two mounted
   *  Harnesses would both answer the same keydown. */
  function renderWithScope(isChatView: boolean): void {
    cleanup();
    handlers = makeHandlers();
    render(<Harness handlers={handlers} isChatView={isChatView} />);
  }

  const CHAT_CHORDS: Array<{ name: keyof ShortcutHandlers; init: KeyboardEventInit }> = [
    { name: 'onPrevChat', init: { key: 'ArrowUp', metaKey: true } },
    { name: 'onNextChat', init: { key: 'ArrowDown', metaKey: true } },
    { name: 'onPrevFolder', init: { key: 'ArrowUp', metaKey: true, shiftKey: true } },
    { name: 'onNextFolder', init: { key: 'ArrowDown', metaKey: true, shiftKey: true } },
    { name: 'onJumpManager', init: { key: 'm', metaKey: true, shiftKey: true } },
    { name: 'onJumpOldestUnread', init: { key: 'j', metaKey: true } },
    { name: 'onToggleArchived', init: { key: 'a', metaKey: true, shiftKey: true } },
    { name: 'onArchiveCurrent', init: { key: 'å', code: 'KeyA', metaKey: true, altKey: true } },
  ];

  for (const chord of CHAT_CHORDS) {
    it(`${chord.name} fires while a chat view is showing`, () => {
      renderWithScope(true);
      fire(chord.init);
      expect(handlers[chord.name]).toHaveBeenCalledTimes(1);
    });

    it(`${chord.name} does NOT fire outside a chat view (Jobs, job editor, Settings, file editor)`, () => {
      renderWithScope(false);
      const ev = fire(chord.init);
      expect(handlers[chord.name]).not.toHaveBeenCalled();
      expect(ev.defaultPrevented).toBe(false);
    });

    it(`${chord.name} does NOT fire from a non-composer text field, even in a chat view`, () => {
      renderWithScope(true);
      const input = document.createElement('input');
      document.body.appendChild(input);
      const ev = fire(chord.init, input);
      expect(handlers[chord.name]).not.toHaveBeenCalled();
      expect(ev.defaultPrevented).toBe(false);
      document.body.removeChild(input);
    });
  }

  // spec/14 § Panes and tabs — ⌘⌥←/→ and ⌘\ are chat-view scoped like the
  // chords above, but NOT ceded to a focused text field: opening a chat
  // focuses the composer by default (spec/14 § Composer), and none of these
  // collide with a field's own editing keys.
  const PANE_CHORDS_IGNORE_TEXT_FIELDS: Array<{
    name: keyof ShortcutHandlers;
    init: KeyboardEventInit;
  }> = [
    { name: 'onPrevTab', init: { key: 'ArrowLeft', metaKey: true, altKey: true } },
    { name: 'onNextTab', init: { key: 'ArrowRight', metaKey: true, altKey: true } },
    { name: 'onSplitPane', init: { key: '\\', metaKey: true } },
  ];

  it('⌘← and ⌘→ are Back and Forward', () => {
    renderWithScope(false);
    fire({ key: 'ArrowLeft', metaKey: true });
    fire({ key: 'ArrowRight', metaKey: true });
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
    expect(handlers.onForward).toHaveBeenCalledTimes(1);
  });

  for (const chord of PANE_CHORDS_IGNORE_TEXT_FIELDS) {
    it(`${chord.name} fires on a tab that is not a chat (Jobs, Settings, Pads)`, () => {
      renderWithScope(false);
      const ev = fire(chord.init);
      expect(handlers[chord.name]).toHaveBeenCalledTimes(1);
      expect(ev.defaultPrevented).toBe(true);
    });

    it(`${chord.name} fires even from the composer (opening a chat focuses it by default)`, () => {
      renderWithScope(true);
      const composer = document.createElement('textarea');
      composer.setAttribute('data-testid', 'composer-input');
      document.body.appendChild(composer);
      const ev = fire(chord.init, composer);
      expect(handlers[chord.name]).toHaveBeenCalledTimes(1);
      expect(ev.defaultPrevented).toBe(true);
      document.body.removeChild(composer);
    });

    it(`${chord.name} fires even from an ordinary text field`, () => {
      renderWithScope(true);
      const input = document.createElement('input');
      document.body.appendChild(input);
      const ev = fire(chord.init, input);
      expect(handlers[chord.name]).toHaveBeenCalledTimes(1);
      expect(ev.defaultPrevented).toBe(true);
      document.body.removeChild(input);
    });
  }

  it('⌘↑/⌘↓ in the chat composer move the caret and never step chats', () => {
    renderWithScope(true);
    const composer = document.createElement('textarea');
    composer.setAttribute('data-testid', 'composer-input');
    document.body.appendChild(composer);
    const up = fire({ key: 'ArrowUp', metaKey: true }, composer);
    const down = fire({ key: 'ArrowDown', metaKey: true }, composer);
    expect(handlers.onPrevChat).not.toHaveBeenCalled();
    expect(handlers.onNextChat).not.toHaveBeenCalled();
    expect(up.defaultPrevented).toBe(false);
    expect(down.defaultPrevented).toBe(false);
    document.body.removeChild(composer);
  });

  // Default text-editing chords must reach every kind of text field untouched.
  const EDIT_CHORDS: Array<[string, Partial<KeyboardEventInit>]> = [
    ['⌘↑', { key: 'ArrowUp', metaKey: true }],
    ['⌘↓', { key: 'ArrowDown', metaKey: true }],
    ['⌘⇧↑', { key: 'ArrowUp', metaKey: true, shiftKey: true }],
    ['⌘⇧↓', { key: 'ArrowDown', metaKey: true, shiftKey: true }],
    ['⌘←', { key: 'ArrowLeft', metaKey: true }],
    ['⌘→', { key: 'ArrowRight', metaKey: true }],
    ['⌥←', { key: 'ArrowLeft', altKey: true }],
    ['⌥→', { key: 'ArrowRight', altKey: true }],
    ['⌃↑', { key: 'ArrowUp', ctrlKey: true }],
    ['⌃↓', { key: 'ArrowDown', ctrlKey: true }],
    ['⌘⌫', { key: 'Backspace', metaKey: true }],
    ['⌥⌫', { key: 'Backspace', altKey: true }],
    ['⌘A', { key: 'a', metaKey: true }],
    ['⌘Z', { key: 'z', metaKey: true }],
    ['⌘C', { key: 'c', metaKey: true }],
    ['⌘V', { key: 'v', metaKey: true }],
    ['⌘X', { key: 'x', metaKey: true }],
  ];
  const FIELDS: Array<[string, () => HTMLElement]> = [
    [
      'composer textarea',
      () => {
        const t = document.createElement('textarea');
        t.setAttribute('data-testid', 'composer-input');
        return t;
      },
    ],
    ['plain textarea', () => document.createElement('textarea')],
    ['text input', () => document.createElement('input')],
  ];
  for (const [fieldName, make] of FIELDS) {
    for (const [chordName, init] of EDIT_CHORDS) {
      it(`${chordName} in a ${fieldName} is left to the browser and fires no handler`, () => {
        renderWithScope(true);
        const el = make();
        document.body.appendChild(el);
        const ev = fire(init, el);
        for (const h of Object.values(handlers)) expect(h).not.toHaveBeenCalled();
        expect(ev.defaultPrevented).toBe(false);
        document.body.removeChild(el);
      });
    }
  }

  it('⌘⇧↑ (folders) does NOT fire from the composer', () => {
    renderWithScope(true);
    const composer = document.createElement('textarea');
    composer.setAttribute('data-testid', 'composer-input');
    document.body.appendChild(composer);
    const ev = fire({ key: 'ArrowUp', metaKey: true, shiftKey: true }, composer);
    expect(handlers.onPrevFolder).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
    document.body.removeChild(composer);
  });

  // The job editor's prompt field is a plain `<textarea>` on a non-chat
  // route — doubly excluded (wrong view AND a text field) — but the concrete
  // case the user hit is enough on its own: ⌘↑ there must move the caret, not step
  // chats.
  it('⌘↑ in a job-editor-shaped prompt field moves the caret and does not navigate (not a chat view)', () => {
    renderWithScope(false);
    const prompt = document.createElement('textarea');
    prompt.setAttribute('data-testid', 'job-spawn-prompt');
    document.body.appendChild(prompt);
    const ev = fire({ key: 'ArrowUp', metaKey: true }, prompt);
    expect(handlers.onPrevChat).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
    document.body.removeChild(prompt);
  });

  it('isChatViewPath: chat routes are true, everything else false', () => {
    expect(isChatViewPath('/')).toBe(true);
    expect(isChatViewPath('/chats/new')).toBe(true);
    expect(isChatViewPath('/chats/abc123')).toBe(true);
    expect(isChatViewPath('/chats/abc123/editor-window')).toBe(false);
    expect(isChatViewPath('/jobs')).toBe(false);
    expect(isChatViewPath('/jobs/abc')).toBe(false);
    expect(isChatViewPath('/settings')).toBe(false);
    expect(isChatViewPath('/settings/voice')).toBe(false);
  });

  it('the cheat sheet labels every chat-scoped row "Chat view"', () => {
    const chatViewRows = SHORTCUT_TABLE.filter((r) =>
      ['⌘ ↑ / ⌘ ↓', '⌘ ⇧ ↑ / ⌘ ⇧ ↓', '⌘ ⇧ M', '⌘ J', '⌘ ⌥ A', '⌘ ⇧ A'].includes(r.keys),
    );
    expect(chatViewRows).toHaveLength(6);
    for (const row of chatViewRows) {
      expect(shortcutScopeLabel(row.scope)).toBe('Chat view');
    }
  });
});

describe('useShortcuts — quote / voice / editor chords', () => {
  it('⌘⇧F focuses the global chat search, distinct from the bare ⌘F page-search chord', () => {
    press({ key: 'f', metaKey: true, shiftKey: true });
    expect(handlers.onSearch).toHaveBeenCalledTimes(1);
    expect(handlers.onSearch).toHaveBeenCalledWith('chats');
  });

  it('⌘⇧D (hold) starts dictation; releasing D ends it', () => {
    press({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true });
    expect(handlers.onVoiceHoldStart).toHaveBeenCalledTimes(1);
    // Holding the key down again (repeat) must not re-fire the start handler.
    press({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true });
    expect(handlers.onVoiceHoldStart).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'D', code: 'KeyD', bubbles: true }));
    expect(handlers.onVoiceHoldEnd).toHaveBeenCalledTimes(1);
  });

  it('a re-render with new handlers mid-hold does not lose the hold: releasing still ends dictation', () => {
    cleanup();
    const first = makeHandlers();
    const view = render(<Harness handlers={first} />);
    press({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true });
    expect(first.onVoiceHoldStart).toHaveBeenCalledTimes(1);
    const second = makeHandlers();
    view.rerender(<Harness handlers={second} />);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'D', code: 'KeyD', bubbles: true }));
    expect(second.onVoiceHoldEnd).toHaveBeenCalledTimes(1);
  });

  it('⌘K still works with Caps Lock on (key arrives upper-case)', () => {
    press({ key: 'K', code: 'KeyK', metaKey: true });
    expect(handlers.onSearch).toHaveBeenCalledWith('k');
  });

  it('keyup for D when not held is a no-op', () => {
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'D', code: 'KeyD', bubbles: true }));
    expect(handlers.onVoiceHoldEnd).not.toHaveBeenCalled();
  });

  it('⌘; no longer dictates', () => {
    press({ key: ';', code: 'Semicolon', metaKey: true });
    expect(handlers.onVoiceHoldStart).not.toHaveBeenCalled();
  });

  it('⌘D without ⇧ is not the dictate chord', () => {
    press({ key: 'd', code: 'KeyD', metaKey: true });
    expect(handlers.onVoiceHoldStart).not.toHaveBeenCalled();
  });

  it('a rebound dictate chord takes over, even one a built-in shortcut uses', () => {
    useUiStore.getState().setDictateChord({ alt: false, shift: false, code: 'KeyK' });
    press({ key: 'k', code: 'KeyK', metaKey: true });
    expect(handlers.onVoiceHoldStart).toHaveBeenCalledTimes(1);
    expect(handlers.onSearch).not.toHaveBeenCalled();
    press({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true });
    expect(handlers.onVoiceHoldStart).toHaveBeenCalledTimes(1);
  });

  it('⌃Space (hold) starts global voice; releasing Space ends it', () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', ctrlKey: true, bubbles: true }),
    );
    expect(handlers.onGlobalVoiceStart).toHaveBeenCalledTimes(1);
    // Repeat keydown while held must not re-fire.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', ctrlKey: true, bubbles: true }),
    );
    expect(handlers.onGlobalVoiceStart).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    expect(handlers.onGlobalVoiceEnd).toHaveBeenCalledTimes(1);
  });

  it('keyup for Space when not held is a no-op', () => {
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    expect(handlers.onGlobalVoiceEnd).not.toHaveBeenCalled();
  });

  // The end handlers report HOW LONG the key was held so the voice layer can
  // tell a chord tap from a genuine press-and-hold (spec/07 § mode 1).
  it('the voice end handlers report the held duration', () => {
    vi.useFakeTimers();
    try {
      press({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true });
      vi.advanceTimersByTime(900);
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'D', code: 'KeyD', bubbles: true }));
      expect(handlers.onVoiceHoldEnd).toHaveBeenCalledWith(900, expect.any(Number));

      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Space', ctrlKey: true, bubbles: true }),
      );
      vi.advanceTimersByTime(40);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
      expect(handlers.onGlobalVoiceEnd).toHaveBeenCalledWith(40);
    } finally {
      vi.useRealTimers();
    }
  });

  it('measures a hold between the key events themselves, not between when their handlers ran', () => {
    // A page busy opening the mic ran the keyup handler late; timed by the
    // handlers, a quick tap read as a hold and committed on release.
    vi.useFakeTimers();
    try {
      const stamped = (type: string, init: KeyboardEventInit, at: number): KeyboardEvent => {
        const e = new KeyboardEvent(type, { bubbles: true, ...init });
        Object.defineProperty(e, 'timeStamp', { value: at });
        return e;
      };
      window.dispatchEvent(
        stamped('keydown', { key: 'D', code: 'KeyD', metaKey: true, shiftKey: true }, 1000),
      );
      expect(handlers.onVoiceHoldStart).toHaveBeenCalledWith(1000);
      vi.advanceTimersByTime(900);
      window.dispatchEvent(stamped('keyup', { key: 'D', code: 'KeyD' }, 1100));
      expect(handlers.onVoiceHoldEnd).toHaveBeenCalledWith(100, 1100);
    } finally {
      vi.useRealTimers();
    }
  });

  // macOS does not deliver the keyup for a character key while ⌘ is still down,
  // so the modifier's own release is the end of the chord. Without this a ⌘⇧D
  // dictation would be left recording with no way to commit it.
  it('releasing the modifier ends a held voice chord', () => {
    press({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true });
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', bubbles: true }));
    expect(handlers.onVoiceHoldEnd).toHaveBeenCalledTimes(1);
    // The lost D keyup arriving later must not end it a second time.
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'D', code: 'KeyD', bubbles: true }));
    expect(handlers.onVoiceHoldEnd).toHaveBeenCalledTimes(1);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', ctrlKey: true, bubbles: true }),
    );
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }));
    expect(handlers.onGlobalVoiceEnd).toHaveBeenCalledTimes(1);
  });

  // spec/14 § Reserved OS chords — ⌘A is select-all, everywhere.
  it('⌘A inside an editable element is left alone (native select-all)', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    // Dispatch directly on the input so `e.target` is the input element (the
    // global window listener still receives it via bubbling).
    const evt = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(evt);
    expect(handlers.onArchiveCurrent).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);
    document.body.removeChild(input);
  });

  it('⌘A over the transcript (non-editable) selects all text — it must NOT archive', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    const evt = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    div.dispatchEvent(evt);
    expect(handlers.onArchiveCurrent).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);
    document.body.removeChild(div);
  });

  it('⌃A (Linux/Windows select-all) is left alone too', () => {
    const evt = new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(evt);
    expect(handlers.onArchiveCurrent).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);
  });

  it('⌘⌥A archives the current chat (macOS reports ⌥A as "å", so match on e.code)', () => {
    press({ key: 'å', code: 'KeyA', metaKey: true, altKey: true });
    expect(handlers.onArchiveCurrent).toHaveBeenCalledTimes(1);
    // …and on layouts that report a plain 'a'.
    press({ key: 'a', code: 'KeyA', metaKey: true, altKey: true });
    expect(handlers.onArchiveCurrent).toHaveBeenCalledTimes(2);
  });

  it('a chord fires only on its exact modifiers: an extra one held is a different chord', () => {
    press({ key: 'A', code: 'KeyA', metaKey: true, shiftKey: true });
    expect(handlers.onToggleArchived).toHaveBeenCalledTimes(1);
    press({ key: 'Å', code: 'KeyA', metaKey: true, altKey: true, shiftKey: true });
    press({ key: 'å', code: 'KeyA', metaKey: true, ctrlKey: true, altKey: true });
    press({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    press({ key: 'N', code: 'KeyN', metaKey: true, altKey: true });
    expect(handlers.onArchiveCurrent).not.toHaveBeenCalled();
    expect(handlers.onToggleArchived).toHaveBeenCalledTimes(1);
    expect(handlers.onNewChat).not.toHaveBeenCalled();
    expect(handlers.onNewChatPicker).not.toHaveBeenCalled();
  });

  it('removes both keydown and keyup listeners on unmount', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<Harness handlers={handlers} />);
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('keyup', expect.any(Function));
    removeSpy.mockRestore();
  });

  it('an unhandled key combination does not call any handler', () => {
    press({ key: 'z' });
    for (const fn of Object.values(handlers)) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('⌘⇧K captures the screen for agents; ⌘K alone still searches', () => {
    const h = makeHandlers();
    render(<Harness handlers={h} />);
    press({ key: 'K', metaKey: true, shiftKey: true });
    expect(h.onCaptureScreen).toHaveBeenCalledTimes(1);
    expect(h.onSearch).not.toHaveBeenCalled();
  });

  it('⌃` toggles the terminal drawer (spec/14 § Terminal)', () => {
    const h = makeHandlers();
    render(<Harness handlers={h} />);
    press({ key: '`', ctrlKey: true });
    expect(h.onToggleTerminal).toHaveBeenCalledTimes(1);
    // A bare backtick is just typing — it must not open a shell.
    press({ key: '`' });
    expect(h.onToggleTerminal).toHaveBeenCalledTimes(1);
  });
});

describe('SHORTCUT_TABLE — cheat-sheet coverage', () => {
  it('lists the G2-required chords for discoverability', () => {
    const keys = SHORTCUT_TABLE.map((e) => e.keys);
    expect(keys).toContain('⌘ ⇧ N');
    expect(keys).toContain('⌘ J');
    expect(keys).toContain('⌘ ⇧ ↑ / ⌘ ⇧ ↓');
    expect(keys).toContain('⌃ `');
  });
});
