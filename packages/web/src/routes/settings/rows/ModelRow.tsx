// A model, by its name from the catalogue. The saved one stays an option so a
// catalogue that changed cannot unpin it.

import { useModelOptions } from '@patch/client';
import type { JSX } from 'react';
import type { ModelEntry } from '@patch/wire/settings';
import { Row } from '../ui.js';
import type { EntryState } from './useEntry.js';
import { Select } from '../../../components/Select.js';

export function ModelRow({
  id,
  entry,
  value,
  hint,
  disabled,
  save,
}: EntryState<ModelEntry>): JSX.Element {
  const saved = String(value ?? '');
  const { options, problem } = useModelOptions(saved);
  const sub = problem ? (
    <span data-testid={`${id}-${problem.kind === 'error' ? 'error' : problem.kind}`}>
      {problem.text}
    </span>
  ) : (
    hint
  );
  return (
    <Row title={entry.label} sub={sub} testid={`${id}-row`}>
      <Select
        aria-label={entry.label}
        data-testid={id}
        value={saved}
        disabled={disabled}
        onChange={(e) => void save(e.target.value)}
      >
        {options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </Select>
    </Row>
  );
}
