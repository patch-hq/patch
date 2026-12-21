import React from 'react';
import {
  hintOf,
  readValue,
  validateNumber,
  writeValue,
  type NumberEntry,
  type Unit,
} from '@patch/wire/settings';
import { Row } from '../../ui/Row';
import { saveSettings } from '@patch/client';
import { ErrorLine, Field, Muted, ToggleSwitch } from '../ui';
import { useDraftField, type RowProps } from './shared';

const UNIT_WORDS: Record<Unit, string> = {
  seconds: 'seconds',
  minutes: 'minutes',
  days: 'days',
  messages: 'messages',
  USD: 'USD',
  ms: 'milliseconds',
  '%': '%',
};

export function NumberRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<NumberEntry>): React.ReactElement {
  const value = readValue(entry, settings) as number;
  const save = (n: number | null): Promise<boolean> =>
    saveSettings(entry.label, writeValue(entry, settings, n));
  const field = useDraftField(String(value), (text) => validateNumber(entry, text), save);
  const subtitle = hintOf(entry, settings);

  const off = entry.off !== undefined && entry.off.value === value;
  return (
    <Row
      title={entry.label}
      subtitle={subtitle}
      right={
        <>
          {entry.off !== undefined ? (
            <ToggleSwitch
              testID={`${id}-on`}
              label={entry.label}
              value={!off}
              disabled={disabled}
              onChange={(on) =>
                void save(on ? (entry.default ?? entry.min ?? 1) : entry.off!.value)
              }
            />
          ) : null}
          {off ? (
            <Muted testID={`${id}-off`}>{entry.off!.label}</Muted>
          ) : (
            <>
              <Field
                testID={id}
                accessibilityLabel={entry.label}
                value={field.draft}
                editable={!disabled}
                onChangeText={field.edit}
                onBlur={field.finish}
                onSubmitEditing={field.finish}
                keyboardType={entry.integer ? 'number-pad' : 'decimal-pad'}
                style={{ width: 80, textAlign: 'center' }}
              />
              {entry.unit !== undefined ? <Muted>{UNIT_WORDS[entry.unit]}</Muted> : null}
            </>
          )}
        </>
      }
    >
      {field.error !== null ? <ErrorLine testID={`${id}-error`} message={field.error} /> : null}
    </Row>
  );
}
