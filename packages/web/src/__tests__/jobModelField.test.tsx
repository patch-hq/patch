import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render as mount, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { resetModelCatalog, setHostModels } from '@patch/client';
import { ModelField } from '../routes/jobs/editor/ModelFields.js';

vi.mock('../api/rest.js', () => ({
  api: { models: vi.fn(async () => ({ models: [], fetchedAt: '' })) },
}));

const onChange = vi.fn();
const models = [
  { id: 'claude-opus-4-1', label: 'Opus 4.1' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
];

function renderField(value: string, hostId = 'h1'): void {
  mount(
    <MemoryRouter>
      <ModelField hostId={hostId} value={value} onChange={onChange} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetModelCatalog();
  onChange.mockReset();
});
afterEach(cleanup);

describe('job editor model field', () => {
  it('reads the job default while nothing is pinned, and picking it stores no model', () => {
    setHostModels('h1', { status: 'ready', models });
    renderField('');
    expect(screen.getByTestId('job-spawn-model')).toHaveTextContent(/^Job default · /);
    fireEvent.click(screen.getByTestId('job-spawn-model'));
    fireEvent.click(screen.getByTestId('model-lead'));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('picks from the shared list, searchable', () => {
    setHostModels('h1', { status: 'ready', models });
    renderField('');
    fireEvent.click(screen.getByTestId('job-spawn-model'));
    fireEvent.change(screen.getByTestId('model-search'), { target: { value: 'sonnet' } });
    fireEvent.click(screen.getByTestId('model-option-claude-sonnet-4-6'));
    expect(onChange).toHaveBeenCalledWith('claude-sonnet-4-6');
  });

  it('keeps showing a saved model the list lacks, and changes nothing on open', () => {
    setHostModels('h1', { status: 'ready', models });
    renderField('claude-retired-1');
    expect(screen.getByTestId('job-spawn-model')).toHaveTextContent('Retired 1');
    fireEvent.click(screen.getByTestId('job-spawn-model'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('says a failed load in words, never the code', () => {
    setHostModels('h1', { status: 'error', models: [], error: 'daemon_timeout' });
    renderField('');
    fireEvent.click(screen.getByTestId('job-spawn-model'));
    expect(screen.getByTestId('model-popup-error')).toHaveTextContent('Host not answering');
  });

  it('is disabled until a host is chosen', () => {
    renderField('', '');
    expect(screen.getByTestId('job-spawn-model')).toBeDisabled();
  });
});
