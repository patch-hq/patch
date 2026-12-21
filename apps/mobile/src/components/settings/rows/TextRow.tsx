import React from 'react';
import {
  hintOf,
  readValue,
  validateText,
  validateTime,
  writeValue,
  type TextEntry,
  type TimeEntry,
} from '@patch/wire/settings';
import { Row } from '../../ui/Row';
import { saveSettings } from '@patch/client';
import { ErrorLine, Field } from '../ui';
import { useDraftField, type RowProps } from './shared';

/** A text or a time of day: edited as a draft, saved when the field is left. */
export function TextRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<TextEntry | TimeEntry>): React.ReactElement {
  const saved = String(readValue(entry, settings) ?? '');
  const field = useDraftField(
    saved,
    (text) => (entry.kind === 'time' ? validateTime(entry, text) : validateText(entry, text)),
    (value) => saveSettings(entry.label, writeValue(entry, settings, value)),
  );
  const multiline = entry.kind === 'text' && entry.multiline === true;
  return (
    <Row title={entry.label} subtitle={hintOf(entry, settings)} stack>
      <Field
        testID={id}
        accessibilityLabel={entry.label}
        value={field.draft}
        editable={!disabled}
        multiline={multiline}
        placeholder={entry.kind === 'time' ? 'HH:MM' : undefined}
        onChangeText={field.edit}
        onBlur={field.finish}
        onSubmitEditing={multiline ? undefined : field.finish}
      />
      {field.error !== null ? <ErrorLine testID={`${id}-error`} message={field.error} /> : null}
    </Row>
  );
}
