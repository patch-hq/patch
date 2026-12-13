// The limit bubble reads the chat's status limit (`chatStatus.limit`); a chat
// whose status carries none shows no bubble.

import { setModelCatalog, resetModelCatalog } from '../lib/models';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { resetOutbox } from '../lib/outbox.js';
import { setActiveWs } from '../api/ws.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { DEFAULT_SHARED_SETTINGS, type WireEvent } from '@patch/wire';
import { fireEvent, waitFor } from '@testing-library/react';
import { api } from '../api/rest.js';

vi.mock('../api/rest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/rest.js')>()),
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    models: vi.fn(async () => ({ models: [], fetchedAt: '' })),
    continueChat: vi.fn(async () => ({
      draft: {
        id: 'draft-linked-l',
        hostId: 'd1',
        folder: '/p',
        text: 'Still unanswered',
        continuedFrom: 'c1',
        updatedAt: 1,
      },
    })),
    setGoal: vi.fn(async () => undefined),
    setReminder: vi.fn(async () => undefined),
    setPreferences: vi.fn(async (patch: Record<string, unknown>) => ({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...patch },
    })),
  },
}));

const RESUME_AT = new Date('2026-08-19T14:30:00.000Z').getTime();

function seed(resumeAt: number | null, block: Partial<import('@patch/wire').OwedLimit> = {}): void {
  const limit =
    resumeAt === null
      ? undefined
      : {
          scope: 'unknown',
          message: '',
          next: 'resume_at_reset' as const,
          resumeAt,
          ...block,
        };
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'test chat',
      folder: '/tmp/foo',
      chatStatus: limit ? { state: 'paused', since: 0, limit } : { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      goalSet: null,
      reminder: null,
    },
  ]);
}

function renderChat(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ChatRoute — the limit bubble', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    resetModelCatalog();
    resetOutbox();
    setActiveWs(null);
  });

  it('shows nothing when there is no limit', () => {
    seed(null);
    renderChat();
    expect(screen.queryByTestId('rate-limit-bar')).toBeNull();
  });

  it('tells you which limit and how long, in a sentence', () => {
    seed(Date.now() + 3_600_000);
    renderChat();
    expect(screen.getByTestId('rate-limit-headline').textContent).toMatch(/usage limit/i);
    expect(screen.getByTestId('rate-limit-countdown').textContent?.trim()).not.toBe('');
  });

  // It is a message about the turn you sent, so it belongs under that turn —
  // not in the stack of permanent-looking strips above the transcript.
  it('sits inside the transcript, not in the banner stack', () => {
    seed(RESUME_AT);
    renderChat();
    const stream = screen.getByTestId('chat-stream');
    expect(stream.contains(screen.getByTestId('rate-limit-bar'))).toBe(true);
  });

  it('has no model picker, no Continue and no Retry: the chat carries on by itself', () => {
    seed(RESUME_AT, { scope: 'session', resetsAt: Date.now() + 60_000 });
    renderChat();
    expect(screen.queryByTestId('rate-limit-change-model')).toBeNull();
    expect(screen.queryByTestId('rate-limit-send')).toBeNull();
    expect(screen.queryByTestId('rate-limit-retry-icon')).toBeNull();
    expect(screen.queryByTestId('rate-limit-behaviour')).toBeNull();
  });

  describe('the card', () => {
    const accounts = [
      { id: 'a1', label: 'Work', connected: true },
      { id: 'a2', label: 'Home', connected: true },
    ];
    const OUT = { session: { status: 'rejected', resetsAt: Date.now() + 3_600_000 } };
    function setup(opts: {
      resetsAt: number;
      other?: 'left' | 'out';
      codex?: boolean;
      overageBlocked?: boolean;
    }): WireEvent[] {
      const sent: WireEvent[] = [];
      setActiveWs({ send: (e: WireEvent) => void sent.push(e) } as never);
      seed(opts.resetsAt, {
        scope: 'session',
        accountId: 'a1',
        accountLabel: 'Work',
        resetsAt: opts.resetsAt,
        ...(opts.overageBlocked ? { overageBlocked: true } : {}),
      } as never);
      useChatStore.setState((st) => ({
        chats: {
          ...st.chats,
          c1: { ...st.chats.c1!, model: 'claude-opus-5', preferredAccountId: 'a1' },
        },
      }));
      usePreferencesStore.setState({
        shared: {
          secrets: {
            claude: accounts,
            codex: opts.codex ? [{ id: 'g1', label: 'GPT', kind: 'chatgpt', connected: true }] : [],
            providerKeys: [],
          },
        } as never,
      });
      usePresenceStore.setState((st) => ({
        hosts: {
          ...st.hosts,
          d1: {
            ...(st.hosts.d1 as object),
            accounts: {
              'claude-code': {
                accounts: [
                  { id: 'a1', usage: OUT },
                  { id: 'a2', usage: opts.other === 'out' ? OUT : undefined },
                ],
              },
            },
          } as never,
        },
      }));
      return sent;
    }

    it('before the reset: heading, reset corner, and what happens next', () => {
      setup({ resetsAt: Date.now() + 16 * 60_000 + 5_000 });
      renderChat();
      expect(screen.getByTestId('rate-limit-headline')).toHaveTextContent('Session limit · Work');
      expect(screen.getByTestId('rate-limit-countdown').textContent).toMatch(
        /^Resets in 16 min · /,
      );
      expect(screen.getByTestId('rate-limit-next')).toHaveTextContent(
        'This chat stays on Work and carries on by itself when it has credit again.',
      );
    });

    it('after the reset: says it is carrying on, with no countdown', () => {
      setup({ resetsAt: Date.now() - 4 * 60_000 - 5_000, other: 'out' });
      renderChat();
      expect(screen.queryByTestId('rate-limit-countdown')).toBeNull();
      expect(screen.getByTestId('rate-limit-next')).toHaveTextContent(
        'Credit is back. Carrying on now.',
      );
    });

    it('an Automatic chat says it carries on by itself and offers no account move', () => {
      setup({ resetsAt: Date.now() + 60_000 });
      useChatStore.setState((st) => ({
        chats: { ...st.chats, c1: { ...st.chats.c1!, preferredAccountId: null } },
      }));
      renderChat();
      expect(screen.getByTestId('rate-limit-next')).toHaveTextContent(
        'Carries on by itself on the first account with credit.',
      );
      expect(screen.queryByTestId('rate-limit-account-a2')).toBeNull();
    });

    it('a pinned chat offers to move it, in words that say it changes the chat, and does not re-send the turn', () => {
      const sent = setup({ resetsAt: Date.now() + 60_000 });
      renderChat();
      const btn = screen.getByTestId('rate-limit-account-a2');
      expect(btn).toHaveTextContent('Move this chat to Home');
      fireEvent.click(btn);
      expect(sent).toContainEqual({
        type: 'chat.account_request',
        chatId: 'c1',
        preferredAccountId: 'a2',
      });
      expect(sent.map((e) => e.type)).not.toContain('chat.resume_now_request');
    });

    it('every other account out: no move is offered', () => {
      setup({ resetsAt: Date.now() + 60_000, other: 'out' });
      renderChat();
      expect(screen.queryByTestId('rate-limit-account-a2')).toBeNull();
    });

    it('offers a connected provider with usage left, and says nothing of one that is out', () => {
      setup({ resetsAt: Date.now() + 60_000, other: 'out', codex: true });
      renderChat();
      expect(screen.getByTestId('rate-limit-provider-codex')).toBeInTheDocument();
    });

    it('Switch provider drafts a linked chat on the other provider, and sends nothing to the host', async () => {
      const sent = setup({ resetsAt: Date.now() + 60_000, other: 'out', codex: true });
      setModelCatalog({
        status: 'ready',
        models: [
          { id: 'claude-opus-5', label: 'Opus' },
          { id: 'openai/gpt-5-codex', label: 'GPT' },
        ],
      });
      renderChat();
      fireEvent.click(screen.getByTestId('rate-limit-provider-codex'));
      await waitFor(() =>
        expect(vi.mocked(api.continueChat)).toHaveBeenCalledWith('c1', {
          model: 'openai/gpt-5-codex',
        }),
      );
      expect(sent.map((e) => e.type)).not.toContain('chat.account_request');
      expect(sent.map((e) => e.type)).not.toContain('chat.resume_now_request');
    });

    it('no other provider connected: nothing to switch to is drawn', () => {
      setup({ resetsAt: Date.now() + 60_000, other: 'out' });
      renderChat();
      expect(screen.queryByTestId('rate-limit-provider-codex')).toBeNull();
    });

    it('Extra usage links out while off, and is not drawn once on', () => {
      setup({ resetsAt: Date.now() + 60_000, overageBlocked: true });
      const { unmount } = renderChat();
      expect(screen.getByTestId('rate-limit-extra-usage').getAttribute('href')).toMatch(
        /claude\.ai/,
      );
      unmount();
      setup({ resetsAt: Date.now() + 60_000 });
      renderChat();
      expect(screen.queryByTestId('rate-limit-extra-usage')).toBeNull();
    });
  });

  it('disappears when the chat reports a turn running', () => {
    seed(RESUME_AT);
    renderChat();
    expect(screen.getByTestId('rate-limit-bar')).toBeInTheDocument();

    // Simulate the host reporting the turn running (timer fired, retry sent).
    act(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'c1',
        hostId: 'd1',
        chatStatus: { state: 'running', since: 0 },
        folder: '/tmp/foo',
        lastUpdated: 1,
        permissionMode: 'bypassPermissions' as const,
      });
    });
    expect(screen.queryByTestId('rate-limit-bar')).toBeNull();
  });
});
