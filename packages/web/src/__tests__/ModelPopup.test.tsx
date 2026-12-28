import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { useRef, type JSX } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { resetModelCatalog, setHostModels } from '@patch/client';
import { ModelPicker } from '../components/ModelPicker.js';

vi.mock('../api/rest.js', () => ({
  api: { models: vi.fn(async () => ({ models: [], fetchedAt: '' })) },
}));

const onSelect = vi.fn();

function renderOpen(): ReturnType<typeof render> {
  const view = render(<Harness open={false} />);
  view.rerender(<Harness />);
  return view;
}

function Harness({ open = true }: { open?: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <MemoryRouter>
      <ModelPicker
        hostId="h1"
        selected="claude-opus-4-1"
        onSelect={onSelect}
        open={open}
        onToggle={() => {}}
        anchorRef={ref}
        testId="pick"
      />
    </MemoryRouter>
  );
}

beforeEach(() => {
  resetModelCatalog();
  onSelect.mockReset();
});
afterEach(cleanup);

describe('model popup', () => {
  it('focuses the search field on open', () => {
    setHostModels('h1', {
      status: 'ready',
      models: [{ id: 'claude-opus-4-1', label: 'Opus 4.1' }],
    });
    renderOpen();
    expect(screen.getByTestId('model-search')).toHaveFocus();
  });

  it('filters live and picks the first match on Enter', () => {
    setHostModels('h1', {
      status: 'ready',
      models: [
        { id: 'claude-opus-4-1', label: 'Opus 4.1' },
        { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
      ],
    });
    renderOpen();
    const input = screen.getByTestId('model-search');
    fireEvent.change(input, { target: { value: 'sonnet' } });
    expect(screen.queryByTestId('model-option-claude-opus-4-1')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('claude-sonnet-4-6');
  });

  it('says when nothing matches', () => {
    setHostModels('h1', {
      status: 'ready',
      models: [{ id: 'claude-opus-4-1', label: 'Opus 4.1' }],
    });
    renderOpen();
    fireEvent.change(screen.getByTestId('model-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('model-popup-empty')).toBeInTheDocument();
  });

  it('shows loading, then an error with Retry', () => {
    setHostModels('h1', { status: 'loading', models: [] });
    const { unmount } = renderOpen();
    expect(screen.getByTestId('model-popup-loading')).toBeInTheDocument();
    unmount();
    setHostModels('h1', { status: 'error', models: [], error: 'upstream' });
    renderOpen();
    expect(screen.getByTestId('model-popup-error')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('lists a thousand models and filters them to one', () => {
    setHostModels('h1', {
      status: 'ready',
      models: Array.from({ length: 1000 }, (_, n) => ({
        id: n === 0 ? 'claude-opus-4-1' : `claude-x-${n}`,
        label: `X ${n}`,
      })),
    });
    renderOpen();
    expect(document.querySelectorAll('[data-testid^="model-option-"]')).toHaveLength(1000);
    fireEvent.change(screen.getByTestId('model-search'), { target: { value: 'claude-x-777' } });
    expect(document.querySelectorAll('[data-testid^="model-option-"]')).toHaveLength(1);
  });
});
