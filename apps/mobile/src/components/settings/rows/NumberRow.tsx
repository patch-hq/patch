import React from 'react';
import {
  hintOf,
  readValue,
  validateNumber,
  writeValue,
  type NumberEntry,
  type Unit,
} from '@patch/wire/settings';
import type { SliderControl } from '@patch/wire/audio';
import { Row } from '../../ui/Row';
import { saveSettings } from '../save';
import { ErrorLine, Field, Muted, ToggleSwitch } from '../ui';
import { SoundSlider } from './SoundSlider';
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

function sliderOf(entry: NumberEntry, default_: number): SliderControl {
  return {
    kind: 'slider',
    key: entry.path,
    label: entry.label,
    default: default_,
    min: entry.min ?? 0,
    max: entry.max ?? 100,
    step: entry.step ?? 1,
    ...(entry.unit === '%' ? { suffix: '%' } : {}),
    ...(entry.off === undefined ? {} : { minLabel: entry.off.label }),
  };
}

export function NumberRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<NumberEntry>): React.ReactElement {
  const value = readValue(entry, settings) as number;
  const save = (n: number): Promise<boolean> =>
    saveSettings(entry.label, writeValue(entry, settings, n));
  const field = useDraftField(String(value), (text) => validateNumber(entry, text), save);
  const subtitle = hintOf(entry, settings);

  if (entry.control?.phone === 'slider') {
    return (
      <Row title={entry.label} subtitle={subtitle} stack>
        <SoundSlider
          control={sliderOf(entry, value)}
          value={value}
          disabled={disabled}
          testID={id}
          onCommit={(n) => void save(n)}
        />
      </Row>
    );
  }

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
