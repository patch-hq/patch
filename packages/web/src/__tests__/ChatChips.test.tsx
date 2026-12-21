// The chat's live things as chips: one per item named by its label, a distinct icon per kind,
// each opening its own detail. Fitting by width is covered by chipFit.test.ts and the e2e specs;
// jsdom has no layout, so everything fits here.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatChips } from '../components/chips/ChatChips.js';
import { api as clientApi, type ChatRow, useChatStore } from '@patch/client';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    chatJobTicks: vi.fn(async () => ({ jobs: [] })),
  },
}));

type Item = Record<string, unknown>;
const NOW = 1_800_000_000_000;
const base = (startedAt: number): Item => ({ startedAt, status: 'running', canStop: true });
const agent = (id: string, startedAt = NOW): Item => ({
  ...base(startedAt),
  kind: 'agent',
  id,
  label: `agent ${id}`,
});
const watch = (id: string, startedAt = NOW): Item => ({
  ...base(startedAt),
  kind: 'watch',
  id,
  label: `watch ${id}`,
  command: 'sleep 9',
  outputFile: `/w/${id}.out`,
});
const proc = (id: string, command: string): Item => ({
  ...base(NOW),
  kind: 'process',
  id,
  label: 'node',
  command,
  pid: 7,
});

const row = { chatId: 'c1', status: 'active', todos: [], running: [] } as unknown as ChatRow;

function renderChips(items: Item[]): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatChips row={row} onEditGoal={() => {}} />
    </QueryClientProvider>,
  );
  act(() => {
    useChatStore.getState().applyEvent({ type: 'chat.running', chatId: 'c1', items } as never);
  });
}

const chips = () => screen.queryAllByTestId('running-chip');

describe('ChatChips running things', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    vi.spyOn(clientApi, 'getDelegateHistory').mockResolvedValue({ events: [] });
  });
  afterEach(cleanup);

  it('draws no running chip for an idle chat', () => {
    renderChips([]);
    expect(chips()).toHaveLength(0);
  });

  it('draws one chip per item, named by its own label, in kind order, newest first', () => {
    renderChips([
      proc('p1', 'node server.js'),
      watch('w1'),
      agent('old', NOW - 5000),
      agent('new', NOW - 1000),
    ]);
    expect(chips().map((c) => [c.dataset['kind'], c.textContent])).toEqual([
      ['agent', 'agent new'],
      ['agent', 'agent old'],
      ['watch', 'watch w1'],
      ['process', 'node server.js'],
    ]);
  });

  it('gives each kind its own icon', () => {
    renderChips([agent('a'), watch('w'), proc('p', 'node')]);
    const icons = chips().map((c) => c.querySelector('svg')!.getAttribute('class'));
    const shapes = chips().map((c) => c.querySelector('svg')!.innerHTML);
    expect(new Set(shapes).size).toBe(3);
    expect(icons.every((c) => c?.includes('chip-live-icon'))).toBe(true);
  });

  it('leaves ended items out', () => {
    renderChips([agent('a'), { ...agent('b'), status: 'done', endedAt: NOW, canStop: false }]);
    expect(chips().map((c) => c.textContent)).toEqual(['agent a']);
  });

  it('opens an agent chip on that agent alone, with its transcript', async () => {
    renderChips([agent('a1'), agent('a2'), watch('w1')]);
    await act(async () => {
      fireEvent.click(chips()[1]!);
    });
    const popover = screen.getByRole('dialog', { name: 'Running' });
    expect(within(popover).getAllByTestId('running-item')).toHaveLength(1);
    expect(within(popover).getByTestId('delegate-transcript-stream')).toBeTruthy();
  });

  it('opens a watch chip on that watch alone', () => {
    renderChips([agent('a1'), watch('w1'), watch('w2')]);
    fireEvent.click(chips().find((c) => c.textContent === 'watch w2')!);
    const popover = screen.getByRole('dialog', { name: 'Running' });
    expect(within(popover).getAllByTestId('running-item')).toHaveLength(1);
    expect(popover.textContent).toContain('watch w2');
  });

  it('closes the detail when the same chip is pressed again', () => {
    renderChips([agent('a1')]);
    fireEvent.click(chips()[0]!);
    fireEvent.click(chips()[0]!);
    expect(screen.queryByRole('dialog', { name: 'Running' })).toBeNull();
  });
});
