import React from 'react';
import { hintOf, readValue, writeValue, type ToggleEntry } from '@patch/wire/settings';
import { Row } from '../../ui/Row';
import { saveSettings } from '@patch/client';
import { ToggleSwitch } from '../ui';
import type { RowProps } from './shared';

export function ToggleRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<ToggleEntry>): React.ReactElement {
  return (
    <Row
      title={entry.label}
      subtitle={hintOf(entry, settings)}
      right={
        <ToggleSwitch
          testID={id}
          label={entry.label}
          value={readValue(entry, settings) === true}
          disabled={disabled}
          onChange={(on) => void saveSettings(entry.label, writeValue(entry, settings, on))}
        />
      }
    />
  );
}
