// A model, by its name from the account's model catalogue. The list is the same from any attached
// host, so it is read across them; the saved value is always kept as an option, so a catalogue
// that changed can never unpin it.

import { catalogueHostId, useHostModels, usePresenceStore } from '@patch/client';
import React from 'react';
import { hintOf, readValue, writeValue, type ModelEntry } from '@patch/wire/settings';
import { OptionPicker } from '../../OptionPicker';
import { Row } from '../../ui/Row';
import { saveSettings } from '@patch/client';
import { ErrorLine } from '../ui';
import type { RowProps } from './shared';

/** A model row for any value, saved however the caller says. */
export function ModelSelect({
  label,
  hint,
  value,
  testID,
  disabled = false,
  onSelect,
}: {
  label: string;
  hint?: string | null;
  value: string;
  testID: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
}): React.ReactElement {
  const catalogueHost = usePresenceStore((s) => catalogueHostId(s.hosts));
  const catalogue = useHostModels(catalogueHost);
  const known = catalogue.models.some((m) => m.id === value);
  const options =
    value !== '' && !known
      ? [{ id: value, label: value }, ...catalogue.models]
      : [...catalogue.models];
  return (
    <Row
      title={label}
      subtitle={catalogueHost === null ? 'The model list isn’t available yet' : hint}
      subtitleTestID={`${testID}-no-host`}
      right={
        <OptionPicker
          testID={testID}
          selectedId={value}
          selectedLabel={options.find((o) => o.id === value)?.label ?? value}
          options={options}
          disabled={disabled}
          onSelect={onSelect}
          emptyText="No models"
        />
      }
    >
      {catalogueHost !== null && catalogue.status === 'error' ? (
        <ErrorLine
          testID={`${testID}-error`}
          message={`Couldn’t load the model list: ${catalogue.error ?? 'unknown error'}`}
        />
      ) : null}
    </Row>
  );
}

export function ModelRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<ModelEntry>): React.ReactElement {
  return (
    <ModelSelect
      label={entry.label}
      hint={hintOf(entry, settings)}
      value={String(readValue(entry, settings) ?? '')}
      testID={id}
      disabled={disabled}
      onSelect={(model) => void saveSettings(entry.label, writeValue(entry, settings, model))}
    />
  );
}
