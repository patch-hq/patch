// spec/04 § Goals — a chat's goals are one chip in the chat bar, opening to its controls, set and
// changed in the goal editor. `/goal <text>` opens the editor on the text;
// confirming it sets the goal and sends the text as the turn.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { GoalSetView } from '@patch/wire';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { GoalEditorHost } from '../components/goal/GoalEditorHost.js';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { resetOutbox } from '../lib/outbox.js';
import { setActiveWs } from '../api/ws.js';
import { goalSetOf } from './goalFixtures.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    setGoal: vi.fn(async () => undefined),
    checkHooks: vi.fn(async () => ({ decision: 'pass' as const, results: [] })),
  },
}));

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
      <GoalEditorHost />
    </MemoryRouter>,
  );
}

const openChip = (): void => {
  fireEvent.click(screen.getByTestId('goal-chip'));
};

const openEditor = (): void => {
  openChip();
  fireEvent.click(screen.getByTestId('goal-edit-link'));
};

function typeAndSend(text: string): void {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

const SEQUENCE = (): GoalSetView => ({
  ...goalSetOf('Cadence designed', {
    phase: 'needs_you',
    checks: 1,
    items: [
      ['Pad published', 'done'],
      ['My answers', 'needs_you'],
      ['I approve', 'open'],
    ],
  }),
  goals: [
    ...goalSetOf('Cadence designed', {
      items: [
        ['Pad published', 'done'],
        ['My answers', 'needs_you'],
        ['I approve', 'open'],
      ],
    }).goals,
    ...goalSetOf('Built and live').goals.map((g) => ({ ...g, id: 'g2' })),
  ],
});

describe('ChatRoute — goals', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.setState({ goalEditor: null, errors: [] } as never);
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    vi.mocked(api.setGoal)
      .mockReset()
      .mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    setActiveWs(null);
  });

  describe('the goal chip', () => {
    it('shows nothing when the chat has no goal', () => {
      seed(null);
      renderChat();
      expect(screen.queryByTestId('goal-chip')).not.toBeInTheDocument();
    });

    it.each([
      ['working', 'Working'],
      ['needs_you', 'Needs you'],
      ['waiting', 'Waiting'],
      ['paused', 'Paused'],
      ['met', 'Met'],
      ['impossible', 'Impossible'],
    ] as const)('says %s on its chip', (phase, label) => {
      seed(goalSetOf('Ship the release', { phase }));
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent(label);
    });

    it('folded, names the goal being worked on', () => {
      seed(SEQUENCE());
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent('Cadence designed');
      expect(screen.queryByTestId('goal-controls')).not.toBeInTheDocument();
    });

    it('a single goal has no "1 of 1"', () => {
      seed(goalSetOf('Ship the release'));
      renderChat();
      openChip();
      expect(screen.getByTestId('goal-banner-meta')).not.toHaveTextContent('of 1');
    });

    it('opens to the goals in order with their checklists, then the totals and Edit goal', () => {
      seed(SEQUENCE());
      renderChat();
      openChip();
      const goals = screen.getAllByTestId('goal-list-goal');
      expect(goals).toHaveLength(2);
      expect(goals[0]).toHaveTextContent('Cadence designed');
      expect(goals[1]).toHaveTextContent('Built and live');
      const marks = within(screen.getByTestId('goal-controls'))
        .getAllByText(/Pad published|My answers|I approve/)
        .map((el) => el.closest('li')!.getAttribute('data-mark'));
      expect(marks).toEqual(['done', 'needs_you', 'open']);
      expect(screen.getByTestId('goal-banner-meta')).toHaveTextContent('1 check · Review · 1 of 2');
      expect(screen.getByTestId('goal-edit-link')).toBeInTheDocument();
    });

    it('a finished set is the same chip, with its outcome', () => {
      seed(goalSetOf('Ship the release', { phase: 'met', endedAt: 61_000 }));
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent('Met');
    });

    it('an archived chat’s open goal is Paused, and says why', () => {
      seed(goalSetOf('Ship the release', { phase: 'needs_you' }), { status: 'archived' });
      renderChat();
      expect(screen.getByTestId('goal-chip')).toHaveTextContent('Paused');
      expect(screen.getByTestId('goal-chip')).not.toHaveTextContent('Needs you');
      openChip();
      expect(screen.getByTestId('goal-banner-note')).toHaveTextContent('archived');
    });

    it('a goal paused because the person stopped the chat says so', () => {
      seed(goalSetOf('Ship the release', { phase: 'paused' }));
      renderChat();
      openChip();
      expect(screen.getByTestId('goal-banner-note')).toHaveTextContent(
        'Paused because you stopped the chat',
      );
    });

    it('Clear goal clears it at once, and puts it back if the host refuses', async () => {
      vi.mocked(api.setGoal).mockRejectedValueOnce(new Error('network down'));
      seed(goalSetOf('Ship the release'));
      renderChat();
      openChip();
      fireEvent.click(screen.getByTestId('goal-clear-btn'));
      expect(screen.queryByTestId('goal-chip')).not.toBeInTheDocument();
      expect(api.setGoal).toHaveBeenCalledWith('c1', null);
      await waitFor(() => expect(screen.getByTestId('goal-chip')).toBeInTheDocument());
      expect(useUiStore.getState().errors[0]?.message).toContain('goal');
    });
  });

  describe('the editor', () => {
    it('opens from the goal chip on the current goals and saves the change', async () => {
      seed(goalSetOf('Ship the release by Friday'));
      renderChat({ send: vi.fn(), requestHistory: vi.fn() });
      openEditor();
      const text = screen.getByTestId('goal-text');
      expect(text).toHaveValue('Ship the release by Friday');
      fireEvent.change(text, { target: { value: 'Ship the release by Monday' } });
      fireEvent.click(screen.getByTestId('goal-confirm'));
      expect(screen.queryByTestId('goal-edit-modal')).not.toBeInTheDocument();
      await waitFor(() =>
        expect(api.setGoal).toHaveBeenCalledWith(
          'c1',
          expect.objectContaining({
            goals: [expect.objectContaining({ id: 'g1', text: 'Ship the release by Monday' })],
          }),
        ),
      );
    });

    it('cancelling changes nothing', () => {
      seed(goalSetOf('Ship the release by Friday'));
      renderChat();
      openEditor();
      fireEvent.change(screen.getByTestId('goal-text'), { target: { value: 'nope' } });
      fireEvent.click(screen.getByTestId('goal-cancel'));
      expect(screen.queryByTestId('goal-edit-modal')).not.toBeInTheDocument();
      expect(api.setGoal).not.toHaveBeenCalled();
    });

    it('a refused save toasts and leaves the goal as it was', async () => {
      vi.mocked(api.setGoal).mockRejectedValueOnce(new Error('network down'));
      seed(goalSetOf('Ship the release by Friday'));
      renderChat();
      openEditor();
      fireEvent.click(screen.getByTestId('goal-confirm'));
      await waitFor(() => expect(useUiStore.getState().errors[0]?.message).toContain('goal'));
      expect(screen.getByTestId('goal-chip')).toHaveTextContent('Ship the release by Friday');
    });
  });

  describe('/goal', () => {
    // The pane also sends housekeeping frames (meeting.get_request, composer_draft.clear); only turns matter here.
    const sentInputs = (ws: { send: ReturnType<typeof vi.fn> }): unknown[] =>
      ws.send.mock.calls.filter(([e]) => e.type === 'chat.input');

    it('<text> opens the editor on the text; Confirm sets the goal and sends the text as the turn', async () => {
      seed(null);
      const ws = { send: vi.fn(), requestHistory: vi.fn() };
      renderChat(ws);
      typeAndSend('/goal Ship the release by Friday');
      expect(screen.getByTestId('goal-text')).toHaveValue('Ship the release by Friday');
      expect(api.setGoal).not.toHaveBeenCalled();
      expect(sentInputs(ws)).toEqual([]);

      fireEvent.click(screen.getByTestId('goal-confirm'));
      await waitFor(() =>
        expect(api.setGoal).toHaveBeenCalledWith(
          'c1',
          expect.objectContaining({
            goals: [expect.objectContaining({ text: 'Ship the release by Friday' })],
          }),
        ),
      );
      await waitFor(() =>
        expect(
          ws.send.mock.calls.some(
            ([e]) => e.type === 'chat.input' && e.message === 'Ship the release by Friday',
          ),
        ).toBe(true),
      );
    });

    it('cancelling the editor sends nothing', () => {
      seed(null);
      const ws = { send: vi.fn(), requestHistory: vi.fn() };
      renderChat(ws);
      typeAndSend('/goal Ship it');
      fireEvent.click(screen.getByTestId('goal-cancel'));
      expect(sentInputs(ws)).toEqual([]);
      expect(api.setGoal).not.toHaveBeenCalled();
    });

    it('a refused set does not send the turn', async () => {
      vi.mocked(api.setGoal).mockRejectedValueOnce(new Error('network down'));
      seed(null);
      const ws = { send: vi.fn(), requestHistory: vi.fn() };
      renderChat(ws);
      typeAndSend('/goal Ship it');
      fireEvent.click(screen.getByTestId('goal-confirm'));
      await waitFor(() => expect(useUiStore.getState().errors[0]?.message).toContain('goal'));
      expect(sentInputs(ws)).toEqual([]);
    });

    it('a bare /goal clears the goal and opens nothing', async () => {
      seed(goalSetOf('an old goal'));
      renderChat();
      typeAndSend('/goal');
      // The first Enter completes the `/goal` autocomplete row into a chip; the second sends it.
      fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Enter' });
      await waitFor(() => expect(api.setGoal).toHaveBeenCalledWith('c1', null));
      expect(screen.queryByTestId('goal-chip')).not.toBeInTheDocument();
      expect(screen.queryByTestId('goal-edit-modal')).not.toBeInTheDocument();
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

    it('lists each item on its own line and asks for a reply in the composer', () => {
      seed(SEQUENCE(), asking);
      renderChat();
      const items = within(screen.getByTestId('needs-you-bar')).getAllByRole('listitem');
      expect(items.map((li) => li.textContent)).toEqual([
        expect.stringContaining('Video or audio?'),
        expect.stringContaining('Cloud or self-hosted?'),
      ]);
      expect(screen.getByTestId('composer-input')).toHaveAttribute(
        'placeholder',
        'Answer, or say what to change',
      );
    });

    it('names the goal that needs the user', () => {
      seed(SEQUENCE(), asking);
      renderChat();
      expect(screen.getByTestId('needs-you-bar')).toHaveTextContent('Goal: Cadence designed');
    });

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

    it('an ask with no items shows its summary as the one line', () => {
      seed(null, { ...asking, statusItems: undefined, statusSummary: 'Plug it in' });
      renderChat();
      expect(within(screen.getByTestId('needs-you-bar')).getAllByRole('listitem')).toHaveLength(1);
      expect(screen.getByTestId('needs-you-bar')).toHaveTextContent('Plug it in');
    });
  });
});
