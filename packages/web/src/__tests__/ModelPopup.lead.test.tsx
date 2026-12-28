import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render as mount, screen, fireEvent, cleanup } from '@testing-library/react';
import { useRef, type JSX } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { resetModelCatalog, setHostModels } from '@patch/client';
import { ModelPicker, type ModelPickerProps } from '../components/ModelPicker.js';

vi.mock('../api/rest.js', () => ({
  api: { models: vi.fn(async () => ({ models: [], fetchedAt: '' })) },
}));
vi.mock('../lib/credit.js', () => ({
  useCredit: () => ({ rows: [], apiKeyProviders: new Set() }),
  modelSpentReason: (id: string) => (id.startsWith('openai/') ? 'ChatGPT limit reached' : null),
}));

const lead = { label: 'Job default · Opus 4.1', onPick: vi.fn() };
const onSelect = vi.fn();
const models = [
  { id: 'claude-opus-4-1', label: 'Opus 4.1' },
  { id: 'openai/gpt-5-codex', label: 'GPT-5 Codex' },
];

/** The popover anchors to a mounted pill, so it opens on the second render. */
function render(ui: JSX.Element): ReturnType<typeof mount> {
  const view = mount(<Harness {...ui.props} open={false} />);
  view.rerender(ui);
  return view;
}

function Harness(props: Partial<ModelPickerProps>): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <MemoryRouter>
      <ModelPicker
        hostId="h1"
        selected={null}
        onSelect={onSelect}
        open
        onToggle={() => {}}
        anchorRef={ref}
        testId="pick"
        lead={lead}
        {...props}
      />
    </MemoryRouter>
  );
}

beforeEach(() => {
  resetModelCatalog();
  onSelect.mockReset();
  lead.onPick.mockReset();
});
afterEach(cleanup);

describe('model popup lead choice', () => {
  it('reads on the pill and is ticked while nothing is pinned', () => {
    setHostModels('h1', { status: 'ready', models });
    render(<Harness />);
    expect(screen.getByTestId('pick')).toHaveTextContent(lead.label);
    expect(screen.getByTestId('model-lead')).toHaveAttribute('aria-selected', 'true');
  });

  it('is not ticked once a model is pinned', () => {
    setHostModels('h1', { status: 'ready', models });
    render(<Harness selected="claude-opus-4-1" />);
    expect(screen.getByTestId('model-lead')).toHaveAttribute('aria-selected', 'false');
  });

  it('stays while searching, while loading, and after a failed load', () => {
    setHostModels('h1', { status: 'ready', models });
    const { unmount } = render(<Harness />);
    fireEvent.change(screen.getByTestId('model-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('model-popup-empty')).toBeInTheDocument();
    expect(screen.getByTestId('model-lead')).toBeInTheDocument();
    unmount();
    setHostModels('h1', { status: 'loading', models: [] });
    const loading = render(<Harness />);
    expect(screen.getByTestId('model-lead')).toBeInTheDocument();
    loading.unmount();
    setHostModels('h1', { status: 'error', models: [], error: 'host_offline' });
    render(<Harness />);
    expect(screen.getByTestId('model-popup-error')).toHaveTextContent('Host offline');
    fireEvent.click(screen.getByTestId('model-lead'));
    expect(lead.onPick).toHaveBeenCalledTimes(1);
  });

  it('keeps a pinned model the list lacks, ticked', () => {
    setHostModels('h1', { status: 'ready', models });
    render(<Harness selected="claude-retired-1" />);
    expect(screen.getByTestId('model-option-claude-retired-1')).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});

describe('model popup of a host with no models', () => {
  it('says so instead of loading for ever', () => {
    setHostModels('h1', { status: 'ready', models: [] });
    render(<Harness />);
    expect(screen.getByTestId('model-popup-empty')).toHaveTextContent('This host offers no models');
    expect(screen.queryByTestId('model-popup-loading')).toBeNull();
  });
});

describe('model popup spent providers', () => {
  it('withholds a spent provider by default', () => {
    setHostModels('h1', { status: 'ready', models });
    render(<Harness lead={undefined} />);
    expect(screen.getByTestId('model-group-codex-limit')).toHaveTextContent('limit reached');
  });

  it('leaves it choosable when the caller does not withhold', () => {
    setHostModels('h1', { status: 'ready', models });
    render(<Harness withholdSpent={false} />);
    fireEvent.click(screen.getByTestId('model-option-openai/gpt-5-codex'));
    expect(onSelect).toHaveBeenCalledWith('openai/gpt-5-codex');
  });
});
