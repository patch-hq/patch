import React from 'react';
import {
  choiceOptions,
  hintOf,
  readValue,
  writeValue,
  type ChoiceEntry,
} from '@patch/wire/settings';
import { OptionPicker } from '../../OptionPicker';
import { Row } from '../../ui/Row';
import { saveSettings } from '@patch/client';
import { Chips } from '../ui';
import type { RowProps } from './shared';

/** Short lists are chips; a long one, or one the definition names a picker for, is a picker. */
const CHIP_LIMIT = 6;

export function ChoiceRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<ChoiceEntry>): React.ReactElement {
  const options = choiceOptions(entry, settings);
  const saved = String(readValue(entry, settings));
  const byKey = new Map(options.map((o) => [String(o.value), o]));
  const label = (key: string): string => byKey.get(key)?.label ?? key;
  const select = (key: string): void => {
    const option = byKey.get(key);
    if (option !== undefined) {
      void saveSettings(entry.label, writeValue(entry, settings, option.value));
    }
  };
  const asPicker =
    (entry.control?.phone ?? (options.length > CHIP_LIMIT ? 'picker' : 'chips')) === 'picker';
  const subtitle = hintOf(entry, settings);
  if (asPicker) {
    return (
      <Row
        title={entry.label}
        subtitle={subtitle}
        right={
          <OptionPicker
            testID={id}
            selectedId={saved}
            selectedLabel={label(saved)}
            options={options.map((o) => ({ id: String(o.value), label: o.label }))}
            disabled={disabled}
            onSelect={select}
            emptyText="Nothing to choose"
          />
        }
      />
    );
  }
  return (
    <Row title={entry.label} subtitle={subtitle} stack>
      <Chips
        options={options.map((o) => String(o.value))}
        selected={saved}
        labelOf={label}
        hintOf={
          options.some((o) => o.hint !== undefined)
            ? (key) => byKey.get(key)?.hint ?? ''
            : undefined
        }
        disabled={disabled}
        testIDPrefix={id}
        labelPrefix={entry.label}
        onSelect={select}
      />
    </Row>
  );
}
