import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import type { JSX } from 'react';
import { openPath } from '../lib/open.js';
import { ToolsPanel } from '../components/ToolsPanel.js';
import { useUiStore } from '../stores/uiStore.js';
import { TOOL_GROUPS, patchToolId as groupToolId, DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  loadDisabledFromStorage,
  useChatStore,
  usePresenceStore,
  useToolsStore,
  usePreferencesStore,
  useBatchStore,
  TOOL_CATALOG,
} from '@patch/client';
import { SidebarViewMenu } from '../components/SidebarViewMenu.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

const KEY = 'patch.tools.disabledByChat.v1';

describe('toolsStore', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    window.localStorage.clear();
    useToolsStore.getState()._reset();
  });

  it('defaults to every tool ON (empty OFF set) per chat', () => {
    const s = useToolsStore.getState();
    expect(s.isDisabled('c1', 'Bash')).toBe(false);
    expect(s.disabledFor('c1')).toEqual([]);
  });

  it('toggle switches a tool OFF then back ON for a chat', () => {
    const s = () => useToolsStore.getState();
    s().toggle('c1', 'Bash');
    expect(s().isDisabled('c1', 'Bash')).toBe(true);
    expect(s().disabledFor('c1')).toEqual(['Bash']);
    s().toggle('c1', 'Bash');
    expect(s().isDisabled('c1', 'Bash')).toBe(false);
    expect(s().disabledFor('c1')).toEqual([]);
  });

  it('scopes the OFF set per chat', () => {
    const s = () => useToolsStore.getState();
    s().toggle('c1', 'Bash');
    expect(s().isDisabled('c1', 'Bash')).toBe(true);
    expect(s().isDisabled('c2', 'Bash')).toBe(false);
  });

  it('persists the OFF set to localStorage and prunes emptied chats', () => {
    const s = () => useToolsStore.getState();
    s().toggle('c1', 'Bash');
    s().toggle('c1', 'mcp__patch__patch_spawn');
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({
      c1: ['Bash', 'mcp__patch__patch_spawn'],
    });
    // Turning both back on removes the chat key entirely (no empty arrays left).
    s().toggle('c1', 'Bash');
    s().toggle('c1', 'mcp__patch__patch_spawn');
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({});
  });

  it('loader hydrates valid chats and drops junk (non-arrays, non-strings, empty lists)', () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ c9: ['WebSearch', 42, 'Read'], bad: 'nope', empty: [] }),
    );
    expect(loadDisabledFromStorage()).toEqual({ c9: ['WebSearch', 'Read'] });
  });

  it('loader returns empty for a missing key', () => {
    window.localStorage.clear();
    expect(loadDisabledFromStorage()).toEqual({});
  });

  it('loader returns empty for a corrupt JSON blob (no throw)', () => {
    window.localStorage.setItem(KEY, '{not json');
    expect(loadDisabledFromStorage()).toEqual({});
  });

  it('loader returns empty for a non-object JSON root', () => {
    window.localStorage.setItem(KEY, JSON.stringify(['nope']));
    // An array is typeof 'object' but has no chat entries → empty set.
    expect(loadDisabledFromStorage()).toEqual({});
    window.localStorage.setItem(KEY, JSON.stringify(null));
    expect(loadDisabledFromStorage()).toEqual({});
  });

  it('a blocked/full localStorage on persist says so and leaves the set unchanged', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded');
    });
    try {
      expect(() => useToolsStore.getState().toggle('cQ', 'Bash')).toThrow('QuotaExceeded');
      expect(useToolsStore.getState().isDisabled('cQ', 'Bash')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// The panel belongs to the chat it was opened for (spec/14 § Tools panel), so it is
// mounted with that chat focused in the layout, as the shell has it. `/chats/c1` is
// the chat every test below opens it for.
function renderPanel(path = '/chats/c1', extra: JSX.Element | null = null) {
  act(() => openPath(path));
  return render(
    <>
      {extra}
      <ToolsPanel />
    </>,
  );
}

/** A bare control that opens a path in the focused tab, so a test can navigate for real. */
function GoTo({ to }: { to: string }): JSX.Element {
  return (
    <button type="button" data-testid="go" onClick={() => openPath(to)}>
      go
    </button>
  );
}

describe('ToolsPanel', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    window.localStorage.clear();
    useToolsStore.getState()._reset();
    useUiStore.setState({ toolsPanelChatId: null });
  });
  afterEach(() => cleanup());

  it('renders nothing when no chat has the panel open', () => {
    renderPanel();
    expect(screen.queryByTestId('tools-panel')).not.toBeInTheDocument();
  });

  it('has a drag-resizable divider whose width persists', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    const panel = screen.getByTestId('tools-panel');
    expect(panel.style.width).toBe('320px');
    const divider = screen.getByTestId('tools-divider');
    expect(divider.getAttribute('role')).toBe('separator');
    divider.setPointerCapture = vi.fn();
    divider.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(divider, { clientX: 1000, pointerId: 1 });
    // Right-docked column: dragging left widens it.
    fireEvent(window, new MouseEvent('pointermove', { clientX: 900 }));
    fireEvent(window, new MouseEvent('pointerup'));
    expect(screen.getByTestId('tools-panel').style.width).toBe('420px');
    expect(window.localStorage.getItem('patch.layout.toolsPanelWidth')).toBe('420');
    fireEvent.doubleClick(divider);
    expect(screen.getByTestId('tools-panel').style.width).toBe('320px');
  });

  it('lists every catalog tool with its description, definition and an on switch (default ON)', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    const panel = screen.getByTestId('tools-panel');
    for (const t of TOOL_CATALOG) {
      expect(screen.getByTestId(`tool-row-${t.label}`)).toBeInTheDocument();
      // Its definition (the parameter signature) is shown.
      expect(screen.getByTestId(`tool-def-${t.label}`).textContent).toContain(t.params);
      // Default: every tool ON (switch checked).
      const sw = screen.getByTestId(`tool-toggle-${t.label}`) as HTMLInputElement;
      expect(sw.checked).toBe(true);
    }
    // What each does — description text is present.
    expect(panel.textContent).toContain('Runs a shell command');
  });

  it('carries no prose beyond the per-tool sentences — no intro, blurb or toggle caption', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    const panel = screen.getByTestId('tools-panel');
    const paras = Array.from(panel.querySelectorAll('p'));
    // Every paragraph in the dialog is a tool description, and each tool has one.
    expect(paras.length).toBe(TOOL_CATALOG.length);
    const descriptions = new Set(TOOL_CATALOG.map((t) => t.description));
    for (const p of paras) expect(descriptions).toContain(p.textContent);
  });

  it('renders each tool its own description sentence', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    for (const t of TOOL_CATALOG) {
      expect(screen.getByTestId(`tool-row-${t.label}`).textContent).toContain(t.description);
    }
  });

  // The tool DESCRIPTION is the sanctioned content exception; the switch beside
  // it is an ordinary control, so its tooltip names the state and stops. It used
  // to read "Off — hidden from the agent" / "On — available to the agent".
  it('titles the per-tool switch with the state alone, not what the state means', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    const label = screen.getByTestId('tool-toggle-Bash').closest('label')!;
    expect(label.getAttribute('title')).toBe('On');
    fireEvent.click(screen.getByTestId('tool-toggle-Bash'));
    expect(screen.getByTestId('tool-toggle-Bash').closest('label')!.getAttribute('title')).toBe(
      'Off',
    );
  });

  it('toggling a tool OFF flips the switch and records it in the per-chat OFF set', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    const bash = screen.getByTestId('tool-toggle-Bash') as HTMLInputElement;
    expect(bash.checked).toBe(true);
    fireEvent.click(bash);
    expect((screen.getByTestId('tool-toggle-Bash') as HTMLInputElement).checked).toBe(false);
    expect(useToolsStore.getState().disabledFor('c1')).toEqual(['Bash']);
    // Turning it back on clears it.
    fireEvent.click(screen.getByTestId('tool-toggle-Bash'));
    expect(useToolsStore.getState().disabledFor('c1')).toEqual([]);
  });

  it('reflects a pre-existing OFF set from the store (switch already off)', () => {
    useToolsStore.getState().toggle('c1', 'mcp__patch__patch_spawn');
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    const spawn = screen.getByTestId('tool-toggle-patch_spawn') as HTMLInputElement;
    expect(spawn.checked).toBe(false);
    // A different tool stays on.
    expect((screen.getByTestId('tool-toggle-Bash') as HTMLInputElement).checked).toBe(true);
  });

  it('closes on the close button and on Escape', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    fireEvent.click(screen.getByTestId('tools-panel-close'));
    expect(useUiStore.getState().toolsPanelChatId).toBeNull();
    cleanup();

    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().toolsPanelChatId).toBeNull();
  });

  it('ignores non-Escape keys while open', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel();
    fireEvent.keyDown(window, { key: 'a' });
    expect(useUiStore.getState().toolsPanelChatId).toBe('c1');
  });
});

// spec/14 § Tools panel — "The panel belongs to the chat it was opened for.
// Navigating anywhere that is not that chat … closes it".
describe('ToolsPanel — closes when the chat it belongs to leaves the screen', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    window.localStorage.clear();
    useToolsStore.getState()._reset();
    useUiStore.setState({ toolsPanelChatId: null });
    useBatchStore.setState({ mode: 'regular' });
  });
  afterEach(() => cleanup());

  for (const to of ['/chats/c2', '/chats/new', '/jobs', '/jobs/j1', '/settings']) {
    it(`clears the open chat and unmounts on navigating to ${to}`, () => {
      useUiStore.getState().setToolsPanelChatId('c1');
      renderPanel('/chats/c1', <GoTo to={to} />);
      expect(screen.getByTestId('tools-panel')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('go'));

      expect(useUiStore.getState().toolsPanelChatId).toBeNull();
      expect(screen.queryByTestId('tools-panel')).not.toBeInTheDocument();
    });
  }

  it('stays open while the route is still its own chat', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel('/chats/c1', <GoTo to="/chats/c1?focus=composer" />);
    fireEvent.click(screen.getByTestId('go'));
    expect(useUiStore.getState().toolsPanelChatId).toBe('c1');
    expect(screen.getByTestId('tools-panel')).toBeInTheDocument();
  });

  // The left sidebar's view dropdown does not change which chat is open, and
  // the spec has the left sidebar keep its view while Tools is open.
  it('stays open across a left-sidebar view switch', () => {
    useUiStore.getState().setToolsPanelChatId('c1');
    renderPanel('/chats/c1', <SidebarViewMenu />);
    fireEvent.click(screen.getByTestId('sidebar-view-trigger'));
    fireEvent.click(screen.getByTestId('sidebar-view-option-batch'));
    expect(useBatchStore.getState().mode).toBe('batch');
    expect(useUiStore.getState().toolsPanelChatId).toBe('c1');
    expect(screen.getByTestId('tools-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('sidebar-view-trigger'));
    fireEvent.click(screen.getByTestId('sidebar-view-option-all'));
    expect(useUiStore.getState().toolsPanelChatId).toBe('c1');
    expect(screen.getByTestId('tools-panel')).toBeInTheDocument();
  });

  // Opening it for the chat already on screen must not immediately self-close.
  it('opens for the chat that is on screen and stays', () => {
    renderPanel('/chats/c9');
    expect(screen.queryByTestId('tools-panel')).not.toBeInTheDocument();
    act(() => useUiStore.getState().setToolsPanelChatId('c9'));
    expect(screen.getByTestId('tools-panel')).toBeInTheDocument();
    expect(useUiStore.getState().toolsPanelChatId).toBe('c9');
  });
});

// A Patch tool's description is edited in Settings → Prompts; the panel links to it.
describe('ToolsPanel — a Patch tool prompt', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    window.localStorage.clear();
    useToolsStore.getState()._reset();
    useUiStore.setState({ toolsPanelChatId: 'c1' });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('links to the tool in Prompts, with no editor of its own', () => {
    renderPanel();
    expect(screen.getByTestId('tool-prompt-edit-patch_peek').getAttribute('href')).toBe(
      '/app/settings/prompts?prompt=tool.patch_peek',
    );
    expect(screen.queryByTestId('tool-prompt-input-patch_peek')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-prompt-edited-patch_peek')).not.toBeInTheDocument();
  });

  it('says when the tool has been edited', () => {
    usePreferencesStore.setState({
      preferences: {
        ...DEFAULT_SHARED_SETTINGS,
        promptOverrides: {
          'tool.patch_peek': { text: 'Old edit.', baseHash: 'h', editedAt: 1 },
        },
      },
    });
    renderPanel();
    expect(screen.getByTestId('tool-prompt-edited-patch_peek')).toBeInTheDocument();
  });

  it('offers no link on a built-in tool', () => {
    renderPanel();
    expect(screen.queryByTestId('tool-prompt-edit-Bash')).not.toBeInTheDocument();
  });
});

describe('ToolsPanel — a tool group off for every agent (Settings → Tools)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useToolsStore.getState()._reset();
    useUiStore.setState({ toolsPanelChatId: 'c1' });
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', hostId: 'h1' } as never },
    });
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, agentToolGroupsOff: ['timers'] },
    });
  });
  afterEach(() => {
    cleanup();
    usePresenceStore.setState({ hosts: {} });
    useChatStore.setState({ chats: {} });
  });

  it('shows a tool of an off group as off and not switchable, and leaves other groups alone', () => {
    renderPanel();
    const wake = screen.getByTestId('tool-toggle-patch_wake_me') as HTMLInputElement;
    expect(wake.checked).toBe(false);
    expect(wake.disabled).toBe(true);
    const send = screen.getByTestId('tool-toggle-patch_send_to') as HTMLInputElement;
    expect(send.checked).toBe(true);
    expect(send.disabled).toBe(false);
  });

  it('every tool a group names is a tool the panel lists', () => {
    const listed = new Set(TOOL_CATALOG.map((t) => t.name));
    for (const g of TOOL_GROUPS) {
      for (const t of g.agentTools) expect(listed.has(groupToolId(t)), t).toBe(true);
    }
  });
});
