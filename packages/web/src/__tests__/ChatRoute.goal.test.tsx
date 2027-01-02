// spec/14 § Goal — the chat bar's goal button opens the goal's steps as one outline. What is typed goes
// to the host when the goal closes; `/goal <text>` goes out as the turn it is typed in.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { GoalSetView } from '@patch/wire';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { api, useChatStore, useGoalDraftStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { setActiveWs } from '../api/ws.js';
import { goalSetOf } from '@patch/client/testing';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    checkHooks: vi.fn(async () => ({ decision: 'pass' as const, results: [] })),
  },
}));

const setGoal = vi.spyOn(api, 'setGoal');

function seed(goalSet: GoalSetView | null, over: Record<string, unknown> = {}): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'fix layout',
      folder: 'foo',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      lastActivityAt: 0,
      goalSet,
      ...over,
    },
  ]);
}

function renderChat(
  ws: { send: ReturnType<typeof vi.fn>; requestHistory?: ReturnType<typeof vi.fn> } | null = null,
): ReturnType<typeof render> {
  if (ws) setActiveWs(ws as never);
  return render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={ws as unknown as null} />} />
      </Routes>
    </MemoryRouter>,
  );
}

const openGoal = (): void => {
  fireEvent.click(screen.getByTestId('goal-chip'));
};
const closeGoal = (): void => {
  fireEvent.click(screen.getByTestId('goal-close'));
};
const steps = (): string[] =>
  screen.getAllByTestId<HTMLTextAreaElement>('goal-text').map((el) => el.value);

function typeAndSend(text: string): void {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

const SEQUENCE = (): GoalSetView => ({
  ...goalSetOf('Cadence designed', {
    items: [
      ['Pad published', 'done'],
      ['My answers', 'open'],
      ['I approve', 'open'],
    ],
  }),
  goals: [
    ...goalSetOf('Cadence designed', {
      items: [
        ['Pad published', 'done'],
        ['My answers', 'open'],
        ['I approve', 'open'],
      ],
    }).goals,
    ...goalSetOf('Built and live').goals.map((g) => ({ ...g, id: 'g2' })),
  ],
});

describe('ChatRoute — goal', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useGoalDraftStore.setState({ drafts: {} });
    useUiStore.setState({ goalOpenChatId: null, errors: [] });
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    setGoal.mockReset().mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    setActiveWs(null);
  });

  describe('the button', () => {
    it('is there, and only says Goal, when the chat has none', () => {
      seed(null);
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent(/^Goal$/);
    });

    it('a single step has no count, and working has no state chip', () => {
      seed(goalSetOf('Ship the release'));
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent(/^Ship the release$/);
      expect(screen.queryByTestId('goal-state')).not.toBeInTheDocument();
    });

    it.each([
      ['waiting', 'Waiting'],
      ['complete', 'Complete'],
    ] as const)('%s says %s', (phase, label) => {
      seed(goalSetOf('Ship the release', { phase }));
      renderChat();
      expect(screen.getByTestId('goal-state')).toHaveTextContent(label);
    });

    it('names the step being worked on and how many are done', () => {
      seed(SEQUENCE());
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent('0/2');
      expect(screen.getByTestId('goal-chip')).toHaveTextContent('Cadence designed');
      expect(screen.queryByTestId('goal-popover')).not.toBeInTheDocument();
    });
  });

  describe('the outline', () => {
    it('opens to every step with its sub-steps under it', () => {
      seed(SEQUENCE());
      renderChat();
      openGoal();
      expect(steps()).toEqual([
        'Cadence designed',
        'Pad published',
        'My answers',
        'I approve',
        'Built and live',
      ]);
      expect(screen.getAllByTestId('goal-line').map((el) => el.dataset['state'])).toEqual([
        'working',
        'done',
        'todo',
        'todo',
        'todo',
      ]);
    });

    it('sends an edit when it closes, once, and not before', async () => {
      seed(goalSetOf('Ship the release by Friday'));
      renderChat({ send: vi.fn(), requestHistory: vi.fn() });
      openGoal();
      fireEvent.change(screen.getByTestId('goal-text'), {
        target: { value: 'Ship the release by Monday' },
      });
      expect(setGoal).not.toHaveBeenCalled();
      closeGoal();
      await waitFor(() => expect(setGoal).toHaveBeenCalledTimes(1));
      expect(setGoal.mock.calls[0]!.slice(0, 2)).toEqual([
        'c1',
        { goals: [expect.objectContaining({ id: 'g1', title: 'Ship the release by Monday' })] },
      ]);
    });

    it('closed with nothing changed, sends nothing', async () => {
      seed(goalSetOf('Ship the release'));
      renderChat();
      openGoal();
      closeGoal();
      await new Promise((r) => setTimeout(r, 20));
      expect(setGoal).not.toHaveBeenCalled();
    });

    it('the bin clears it at once, and a refusal puts it back and says so', async () => {
      setGoal.mockRejectedValueOnce(new Error('network down'));
      seed(goalSetOf('Ship the release'));
      renderChat();
      openGoal();
      fireEvent.click(screen.getByTestId('goal-clear-btn'));
      expect(screen.getByTestId('goal-chip')).toHaveTextContent(/^Goal$/);
      await waitFor(() => expect(setGoal.mock.calls[0]!.slice(0, 2)).toEqual(['c1', null]));
      await waitFor(() =>
        expect(screen.getByTestId('goal-chip')).toHaveTextContent('Ship the release'),
      );
    });
  });

  describe('/goal', () => {
    it('<text> goes out as it was typed: the host adds it to the goal', async () => {
      seed(null);
      const ws = { send: vi.fn(), requestHistory: vi.fn() };
      renderChat(ws);
      typeAndSend('/goal Ship the release by Friday');
      await waitFor(() =>
        expect(ws.send.mock.calls.map(([e]) => e).filter((e) => e.type === 'chat.input')).toEqual([
          expect.objectContaining({ message: '/goal Ship the release by Friday' }),
        ]),
      );
      expect(setGoal).not.toHaveBeenCalled();
    });

    it('bare, clears the goal and sends no turn', async () => {
      seed(goalSetOf('an old goal'));
      const ws = { send: vi.fn(), requestHistory: vi.fn() };
      renderChat(ws);
      typeAndSend('/goal');
      // The first Enter completes the `/goal` autocomplete row into a chip; the second sends it.
      fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Enter' });
      await waitFor(() => expect(setGoal.mock.calls[0]?.slice(0, 2)).toEqual(['c1', null]));
      expect(ws.send.mock.calls.filter(([e]) => e.type === 'chat.input')).toEqual([]);
    });
  });

  describe('Needs you', () => {
    const asking = {
      chatStatus: { state: 'waiting_for_user', since: 0 },
      statusKind: 'question' as const,
      statusDeclared: true,
      statusSummary: 'Two questions',
      statusItems: ['Video or audio?', 'Cloud or self-hosted?'],
    };

    it('typing a reply is an ordinary turn', async () => {
      seed(SEQUENCE(), asking);
      const ws = { send: vi.fn(), requestHistory: vi.fn() };
      renderChat(ws);
      typeAndSend('Audio only, self-hosted');
      await waitFor(() =>
        expect(
          ws.send.mock.calls.some(
            ([e]) => e.type === 'chat.input' && e.message === 'Audio only, self-hosted',
          ),
        ).toBe(true),
      );
    });
  });
});
