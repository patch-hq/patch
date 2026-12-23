import type { JSX } from 'react';
import type { ToggleEntry } from '@patch/wire/settings';
import { Toggle } from '../../../components/Toggle.js';
import { openVoicePicker } from '../../../stores/voicePickerStore.js';
import { Row } from '../ui.js';
import type { EntryState } from './useEntry.js';

export function ToggleRow({
  id,
  entry,
  value,
  hint,
  disabled,
  save,
}: EntryState<ToggleEntry>): JSX.Element {
  return (
    <Row title={entry.label} sub={hint} testid={`${id}-row`}>
      <Toggle
        checked={value === true}
        disabled={disabled}
        ariaLabel={entry.label}
        testid={id}
        onChange={(next) => {
          if (next && entry.setup !== undefined) openVoicePicker();
          else void save(next);
        }}
      />
    </Row>
  );
}
