// A chat row says what the chat is still waiting for, and says nothing when it is waiting for nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ChatRow } from '@patch/client';
import { ChatRowView } from '../components/SidebarChatRow.js';

afterEach(cleanup);

const idle = {
  chatId: 'c1',
  hostId: 'h1',
  name: 'Bug hunt',
  folder: '/p',
  chatStatus: { state: 'idle', since: 0 },
  status: 'active',
  pinned: false,
  pinnedAt: null,
  lastUpdated: 1,
  lastActivityAt: Date.now() - 3_600_000,
  pendingWake: null,
  goalSet: null,
  backgroundTasks: 0,
  runningAgents: 0,
};

function show(over: Record<string, unknown>, props: { archived?: boolean } = {}): void {
  render(
    <MemoryRouter>
      <ChatRowView row={{ ...idle, ...over } as unknown as ChatRow} {...props} />
    </MemoryRouter>,
  );
}

describe('the pending line on a sidebar row', () => {
  it('is absent when nothing is pending', () => {
    show({});
    expect(screen.queryByTestId('row-pending-c1')).toBeNull();
  });

  it('lists the wake, watches and sub-agents', () => {
    show({
      pendingWake: { message: 'm', fireAt: Date.now() + 60_000, every: 600_000 },
      backgroundTasks: 3,
      runningAgents: 1,
    });
    expect(screen.getByTestId('row-pending-c1')).toHaveTextContent(
      'Wake every 10m2 watches1 agent',
    );
  });

  it('names the open goal', () => {
    show({
      goalSet: {
        goals: [{ id: 'g', title: 'ship it', instructions: '', items: [], judgeChatId: null }],
        current: 0,
        phase: 'working',
        lastCheck: null,
        startedAt: 1,
      },
    });
    expect(screen.getByTestId('row-pending-c1')).toHaveTextContent('Goal: ship it');
  });

  it('is left off an archived row', () => {
    show({ backgroundTasks: 2, runningAgents: 0 }, { archived: true });
    expect(screen.queryByTestId('row-pending-c1')).toBeNull();
  });
});
