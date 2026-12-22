import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { AgentEntry } from '@patch/wire';
import { AgentRow } from '../components/AgentRow.js';
import { findTab } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';

const agent = (id: string, state: AgentEntry['state'] = 'working'): AgentEntry => ({
  id,
  label: `agent ${id}`,
  state,
});

describe('AgentRow', () => {
  afterEach(cleanup);

  it('renders nothing when there are no agents', () => {
    const { container } = render(<AgentRow agents={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws one block per agent in the order given, each in its state', () => {
    render(<AgentRow agents={[agent('a', 'waiting'), agent('b'), agent('c', 'paused')]} />);
    expect(
      screen.getAllByTestId('agent-block').map((b) => [b.textContent, b.dataset['state']]),
    ).toEqual([
      ['agent a', 'waiting'],
      ['agent b', 'working'],
      ['agent c', 'paused'],
    ]);
  });

  it('keeps a thousand agents in the one row', () => {
    render(<AgentRow agents={Array.from({ length: 1000 }, (_, i) => agent(`a${i}`))} />);
    expect(screen.getAllByTestId('agent-row')).toHaveLength(1);
    expect(screen.getAllByTestId('agent-block')).toHaveLength(1000);
  });

  it("opens the agent's own chat when its block is pressed", () => {
    render(<AgentRow agents={[agent('a1')]} />);
    fireEvent.click(screen.getByTestId('agent-block'));
    expect(findTab(useLayoutStore.getState(), { kind: 'chat', chatId: 'a1' })).toBeDefined();
  });
});
