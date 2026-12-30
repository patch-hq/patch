import { act, fireEvent, render, screen } from '@testing-library/react';
import { useNavStore, usePlacesStore, useSearchStore } from '@patch/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickOpen } from '../files/QuickOpen.js';
import { useFilesUiStore } from '../files/filesUiStore.js';

const idle = useSearchStore.getState().names;
const start = vi.fn<(request: { kind: string }) => void>();

beforeEach(() => {
  start.mockClear();
  usePlacesStore.setState({ load: vi.fn(async () => undefined) });
  useSearchStore.setState({
    start,
    cancel: vi.fn(),
    closeNames: vi.fn(),
    names: idle,
    content: idle,
  });
  useNavStore.setState({ location: { d1: '/proj' } });
  useFilesUiStore.setState({ hostId: 'd1', quickOpen: true, newFile: null });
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

  const type = (text: string): void => {
    fireEvent.change(screen.getByTestId('quick-open-input'), { target: { value: text } });
  };
  const newRow = () => screen.queryByTestId('quick-open-new');

  it('offers a new file before anything is typed, in the folder shown', () => {
    render(<QuickOpen />);
    expect(newRow()?.textContent).toBe('New file');
    fireEvent.click(newRow()!);
    expect(useFilesUiStore.getState()).toMatchObject({
      quickOpen: false,
      newFile: { place: { hostId: 'd1', folder: '/proj' }, name: '' },
    });
  });

  it('offers one of the typed name after the matches, once both searches have answered', () => {
    render(<QuickOpen />);
    type('docs/ideas.md');
    expect(newRow()).toBeNull();
    act(() => useSearchStore.setState({ names: { ...idle, files: ['old-ideas.md'], done: true } }));
    expect(newRow()).toBeNull();
    act(() => useSearchStore.setState({ content: { ...idle, done: true } }));
    expect(newRow()?.textContent).toBe('New file ideas.md/proj/docs');
    const input = screen.getByTestId('quick-open-input');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useFilesUiStore.getState().newFile).toEqual({
      place: { hostId: 'd1', folder: '/proj/docs' },
      name: 'ideas.md',
    });
  });

  it('puts opening a typed path ahead of making it', () => {
    render(<QuickOpen />);
    type('/etc/x.conf');
    expect(screen.getByTestId('quick-open-path').className).toContain('on');
    expect(newRow()?.textContent).toBe('New file x.conf/etc');
  });
});
