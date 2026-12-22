import { act, render, screen } from '@testing-library/react';
import { useNavStore, usePlacesStore, useSearchStore } from '@patch/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickOpen } from '../files/QuickOpen.js';
import { useFilesUiStore } from '../files/filesUiStore.js';

const idle = useSearchStore.getState().names;
const start = vi.fn<(request: { kind: string }) => void>();

beforeEach(() => {
  start.mockClear();
  usePlacesStore.setState({ load: vi.fn(async () => undefined) });
  useSearchStore.setState({ start, cancel: vi.fn(), closeNames: vi.fn() });
  useNavStore.setState({ location: { d1: '/proj' } });
  useFilesUiStore.setState({ hostId: 'd1', quickOpen: true });
});

describe('⌘P', () => {
  it('lists file-name matches, then line matches, for the same query', async () => {
    render(<QuickOpen />);
    const input = await screen.findByTestId('quick-open-input');
    await act(async () => {
      (input as HTMLInputElement).focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, 'todo');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const started = start.mock.calls.map(([request]) => request.kind);
    expect(started).toEqual(['names', 'content']);
    act(() =>
      useSearchStore.setState({
        names: { ...idle, files: ['todo.txt'] },
        content: {
          ...idle,
          matches: [{ path: 'a.ts', line: 3, column: 1, preview: '// todo: later' }],
        },
      }),
    );
    const rows = screen.getAllByTestId('quick-open-hit').map((r) => r.textContent);
    expect(rows).toEqual(['todo.txttodo.txt', '// todo: latera.ts:3']);
  });
});
