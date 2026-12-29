import { api as sharedApi } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { QuietBar } from './helpers/QuietBar.js';
import { useUiStore } from '../stores/uiStore.js';
import { type ChatRow, useChatStore } from '@patch/client';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
  },
}));

vi.mock('../lib/voiceController.js', () => ({
  startVoiceCall: vi.fn(async () => {}),
}));

function row(overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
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
    model: null,
    effort: null,
    ...overrides,
  };
}

let deleteChat: MockInstance<(typeof sharedApi)['deleteChat']>;

describe('ConfirmModal + uiStore.confirm', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    useUiStore.setState({ confirmDialog: null });
    deleteChat = vi.spyOn(sharedApi, 'deleteChat').mockResolvedValue(undefined as never);
    vi.spyOn(sharedApi, 'pinChat').mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    cleanup();
  });

  it('renders nothing when there is no pending confirm', () => {
    render(<ConfirmModal />);
    expect(screen.queryByTestId('confirm-modal')).not.toBeInTheDocument();
  });

  it('shows a custom (non-native) modal with the title, message and both buttons', () => {
    render(<ConfirmModal />);
    act(() => {
      void useUiStore.getState().confirm({
        title: 'Delete chat',
        message: 'Really delete this?',
        confirmLabel: 'Delete',
        danger: true,
      });
    });
    const modal = screen.getByTestId('confirm-modal');
    expect(modal).toBeInTheDocument();
    // It is a real accessible dialog element — not the OS native confirm().
    expect(modal).toHaveAttribute('role', 'dialog');
    expect(modal).toHaveAttribute('aria-modal', 'true');
    expect(modal.textContent).toContain('Delete chat');
    expect(modal.textContent).toContain('Really delete this?');
    expect(screen.getByTestId('confirm-ok').textContent).toBe('Delete');
    expect(screen.getByTestId('confirm-cancel')).toBeInTheDocument();
    // Danger confirms get the danger styling.
    expect(screen.getByTestId('confirm-ok').className).toContain('danger');
  });

  it('resolves true and closes when the confirm button is clicked', async () => {
    render(<ConfirmModal />);
    let result: boolean | null = null;
    act(() => {
      void useUiStore
        .getState()
        .confirm({ message: 'go?' })
        .then((r) => {
          result = r;
        });
    });
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await vi.waitFor(() => expect(result).toBe(true));
    expect(useUiStore.getState().confirmDialog).toBeNull();
    expect(screen.queryByTestId('confirm-modal')).not.toBeInTheDocument();
  });

  it('resolves false and closes when the cancel button is clicked', async () => {
    render(<ConfirmModal />);
    let result: boolean | null = null;
    act(() => {
      void useUiStore
        .getState()
        .confirm({ message: 'go?' })
        .then((r) => {
          result = r;
        });
    });
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await vi.waitFor(() => expect(result).toBe(false));
    expect(useUiStore.getState().confirmDialog).toBeNull();
  });

  it('starts on the confirm button, and Enter on the box confirms', async () => {
    render(<ConfirmModal />);
    let answer!: Promise<boolean>;
    act(() => {
      answer = useUiStore.getState().confirm({ message: 'go?', danger: true });
    });
    expect(screen.getByTestId('confirm-ok')).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId('confirm-modal'), { key: 'Enter' });
    expect(await answer).toBe(true);
  });

  it('told to start on Cancel, it does, and Enter on the box confirms nothing', () => {
    render(<ConfirmModal />);
    act(() => {
      void useUiStore.getState().confirm({ message: 'go?', startOn: 'cancel' });
    });
    expect(screen.getByTestId('confirm-cancel')).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId('confirm-modal'), { key: 'Enter' });
    expect(screen.getByTestId('confirm-modal')).toBeInTheDocument();
  });

  it('resolves false when Escape is pressed', async () => {
    render(<ConfirmModal />);
    let result: boolean | null = null;
    act(() => {
      void useUiStore
        .getState()
        .confirm({ message: 'go?' })
        .then((r) => {
          result = r;
        });
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    await vi.waitFor(() => expect(result).toBe(false));
    expect(useUiStore.getState().confirmDialog).toBeNull();
  });

  it('resolves false when the backdrop is clicked', async () => {
    render(<ConfirmModal />);
    let result: boolean | null = null;
    act(() => {
      void useUiStore
        .getState()
        .confirm({ message: 'go?' })
        .then((r) => {
          result = r;
        });
    });
    fireEvent.click(screen.getByTestId('confirm-modal-backdrop'));
    await vi.waitFor(() => expect(result).toBe(false));
  });

  it('does NOT call the native window.confirm', () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(<ConfirmModal />);
    act(() => {
      void useUiStore.getState().confirm({ message: 'go?' });
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  // Wiring: the ChatBar delete action must drive the CUSTOM modal, not the
  // OS-native confirm(), and only delete after the user confirms in it.
  it('ChatBar delete opens the custom modal and deletes after confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    useChatStore
      .getState()
      .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '~/p' });
    render(
      <MemoryRouter>
        <QuietBar row={row()} />
        <ConfirmModal />
      </MemoryRouter>,
    );
    // Delete lives behind the bar's ⋯ overflow menu.
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-delete'));
    // Native confirm never fires; the custom modal appears instead.
    expect(confirmSpy).not.toHaveBeenCalled();
    const modal = await screen.findByTestId('confirm-modal');
    expect(modal.textContent).toContain('fix layout');
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await vi.waitFor(() => {
      expect(deleteChat).toHaveBeenCalledWith('c1', expect.anything());
    });
    confirmSpy.mockRestore();
  });

  it('ChatBar delete does nothing when the modal is cancelled', async () => {
    render(
      <MemoryRouter>
        <QuietBar row={row()} />
        <ConfirmModal />
      </MemoryRouter>,
    );
    // Delete lives behind the bar's ⋯ overflow menu.
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-delete'));
    await screen.findByTestId('confirm-modal');
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await vi.waitFor(() => {
      expect(screen.queryByTestId('confirm-modal')).not.toBeInTheDocument();
    });
    expect(deleteChat).not.toHaveBeenCalled();
  });
});
