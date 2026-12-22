import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SystemLine } from '@patch/wire';
import { SystemLines } from '../chat/timeline/SystemLine.js';
import { type ChatEventEntry, useChatStore } from '@patch/client';

afterEach(cleanup);

const entry = (seq: number, line: SystemLine): ChatEventEntry => ({
  key: `s${seq}`,
  seq,
  rank: seq,
  kind: 'line',
  line,
});

function draw(lines: SystemLine[]): HTMLElement {
  const { container } = render(
    <MemoryRouter>
      <SystemLines entries={lines.map((l, i) => entry(i + 1, l))} chatId="c1" />
    </MemoryRouter>,
  );
  return container;
}

const typed = (type: string): HTMLElement =>
  document.querySelector(`[data-line-type="${type}"]`) as HTMLElement;

describe('SystemLines', () => {
  it('draws consecutive lines as one group', () => {
    const c = draw([
      { type: 'session_gone' },
      { type: 'notice', text: 'Cleared' },
      { type: 'call', text: '4 min' },
    ]);
    expect(c.querySelectorAll('.sysline-group')).toHaveLength(1);
    expect(screen.getAllByTestId('system-line')).toHaveLength(3);
  });

  it('shows a label with its quiet detail', () => {
    draw([{ type: 'agent_returned', id: 'a1', title: 'the sweep', reply: 'done' }]);
    const line = typed('agent_returned');
    expect(line.querySelector('.sl-label')).toHaveTextContent('Agent returned');
    expect(line.querySelector('.sl-detail')).toHaveTextContent('the sweep');
  });

  it('words a host that was away from its name and clock span', () => {
    draw([
      { type: 'host_offline', hostName: 'Mac', from: 1_700_000_000_000, to: 1_700_000_600_000 },
    ]);
    const line = typed('host_offline');
    expect(line.querySelector('.sl-label')).toHaveTextContent('Mac was offline');
    expect(line.querySelector('.sl-detail')).toHaveTextContent(/\d\d:\d\d.\d\d:\d\d/);
  });

  it('opens a body only on a line that has one, and shows the chevron for those alone', () => {
    draw([
      {
        type: 'goal',
        kind: 'impossible',
        index: 0,
        title: 'CI',
        done: 0,
        total: 1,
        reason: 'CI is green',
      },
      { type: 'notice', text: 'plain' },
    ]);
    expect(typed('notice').querySelector('.sl-chev')).toBeNull();
    const goal = typed('goal');
    expect(goal.querySelector('.sl-chev')).not.toBeNull();
    expect(screen.queryByTestId('system-line-body')).toBeNull();
    fireEvent.click(goal.querySelector('button.sl-main')!);
    expect(screen.getByTestId('system-line-body')).toHaveTextContent('CI is green');
    fireEvent.click(goal.querySelector('button.sl-main')!);
    expect(screen.queryByTestId('system-line-body')).toBeNull();
  });

  it('lists a compaction’s figures when opened', () => {
    draw([{ type: 'compaction', trigger: 'auto', preTokens: 182000, postTokens: 31000 }]);
    fireEvent.click(typed('compaction').querySelector('button.sl-main')!);
    expect(screen.getByTestId('system-line-body')).toHaveTextContent('182,000 tokens');
  });

  it('renders an agent’s reply as markdown with a way back to the agent', () => {
    draw([{ type: 'agent_returned', title: 'Scout', id: 'a1', reply: 'Found the **race**' }]);
    fireEvent.click(typed('agent_returned').querySelector('button.sl-main')!);
    expect(screen.getByTestId('system-line-body').querySelector('strong')).toHaveTextContent(
      'race',
    );
    expect(screen.getByTestId('agent-return-jump')).toBeInTheDocument();
  });

  describe('tone', () => {
    it.each([
      [{ type: 'goal', kind: 'impossible', index: 0, title: 't', done: 1, total: 1 }, 'bad'],
      [{ type: 'goal_appeal', result: 'rejected', reason: '' }, 'bad'],
      [{ type: 'notice', text: 'x' }, 'neutral'],
    ] as [SystemLine, string][])('%j is %s', (line, tone) => {
      draw([line]);
      expect(typed(line.type)).toHaveClass(tone);
    });
  });

  describe('actions', () => {
    it('offers a linked chat from an expired session until one exists', () => {
      draw([{ type: 'session_gone' }]);
      expect(screen.getByTestId('session-gone-linked-chat')).toHaveTextContent(
        'Start a linked chat',
      );
      cleanup();
      useChatStore.setState({
        chats: { c1: { chatId: 'c1', continuedIn: 'c2' } as never },
      });
      draw([{ type: 'session_gone' }]);
      expect(screen.queryByTestId('session-gone-linked-chat')).toBeNull();
      useChatStore.setState({ chats: {} });
    });

    it('links a continued chat to the one it moved to', () => {
      draw([{ type: 'linked_chat', chatId: 'c9' }]);
      expect(screen.getByTestId('linked-chat-open')).toHaveAttribute('href', '/app/chats/c9');
    });

    it('a note links to the prompt it is, by its label', () => {
      draw([{ type: 'note', label: 'Goal set', text: 'A goal has been set on this chat: x' }]);
      expect(screen.getByTestId('note-prompt-link')).toHaveAttribute(
        'href',
        '/app/settings/prompts?prompt=note.goal-set',
      );
    });

    it('a note that no prompt declares has no link', () => {
      draw([{ type: 'note', label: 'Something else', text: 'x' }]);
      expect(screen.queryByTestId('note-prompt-link')).toBeNull();
    });

    it('a goal check reads the judge chat read-only, with its message', () => {
      draw([
        {
          type: 'goal',
          kind: 'checked',
          index: 0,
          title: 'Ship',
          done: 0,
          total: 0,
          verdict: 'not_complete',
          message: 'Tests still fail',
          judgeChatId: 'j1',
        },
      ]);
      expect(screen.getByTestId('goal-check')).toHaveTextContent('Not complete');
      expect(screen.getByTestId('goal-check')).toHaveTextContent('Tests still fail');
      fireEvent.click(screen.getByTestId('goal-judge-open'));
      expect(screen.getByTestId('goal-judge-modal')).toBeInTheDocument();
      expect(screen.getByTestId('delegate-transcript-stream')).toBeInTheDocument();
    });

    it('a failed check says the judge stopped and will run again', () => {
      draw([
        {
          type: 'goal',
          kind: 'checked',
          index: 0,
          title: 'Ship',
          done: 0,
          total: 0,
          verdict: 'failed',
        },
      ]);
      expect(screen.getByTestId('goal-check')).toHaveTextContent(
        'The judge stopped before deciding. It runs again at the next stop.',
      );
      expect(screen.queryByTestId('goal-judge-open')).toBeNull();
    });

    it('a goal completing is a card with its ticked items; the last one adds the all-complete card', () => {
      draw([
        {
          type: 'goal',
          kind: 'met',
          index: 1,
          goals: 2,
          title: 'Ship',
          done: 2,
          total: 2,
          items: ['Built', 'Deployed'],
          last: { goals: 2, elapsedMs: 3_720_000 },
        },
      ]);
      expect(screen.getByTestId('goal-complete')).toHaveTextContent('Goal 2 of 2 complete');
      expect(screen.getByTestId('goal-complete').querySelectorAll('li')).toHaveLength(2);
      expect(screen.getByTestId('goal-all-complete')).toHaveTextContent('2 goals · 1 h 2 m');
    });

    it('a goal starting is a start line with its place in the set', () => {
      draw([
        { type: 'goal', kind: 'started', index: 0, goals: 3, title: 'Ship', done: 0, total: 0 },
      ]);
      expect(screen.getByTestId('goal-start')).toHaveTextContent('Goal 1 of 3');
    });
  });

  it('draws a call’s reply as a card, not a line', () => {
    draw([{ type: 'call_reply', chatId: null, title: 'Notes', text: 'done', failed: false }]);
    expect(screen.getByTestId('call-reply')).toBeInTheDocument();
    expect(screen.queryByTestId('system-line')).toBeNull();
  });
});
