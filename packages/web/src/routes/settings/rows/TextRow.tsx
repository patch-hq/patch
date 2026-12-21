// Text and time. Same draft rule as a number: committed on Enter (single line)
// or on leaving the field, and a value the schema refuses is said inline.

import type { JSX } from 'react';
import { validateText, validateTime, type TextEntry, type TimeEntry } from '@patch/wire/settings';
import { Row } from '../ui.js';
import { useDraft } from './useDraft.js';
import type { EntryState } from './useEntry.js';

export function TextRow(state: EntryState<TextEntry | TimeEntry>): JSX.Element {
  const { id, entry, value, hint, disabled, save } = state;
  const saved = String(value ?? '');
  const draft = useDraft(
    saved,
    (text) => (entry.kind === 'time' ? validateTime(entry, text) : validateText(entry, text)),
    save,
    (next) => next === saved,
  );
  const multiline = entry.kind === 'text' && entry.multiline === true;
  const props = {
    'aria-label': entry.label,
    'aria-invalid': draft.problem !== null,
    'data-testid': id,
    value: draft.text,
    disabled,
    onBlur: draft.commit,
  };
  return (
    <Row
      title={entry.label}
      sub={
        draft.problem === null ? hint : <span data-testid={`${id}-invalid`}>{draft.problem}</span>
      }
      testid={`${id}-row`}
    >
      {multiline ? (
        <textarea {...props} rows={3} onChange={(e) => draft.edit(e.target.value)} />
      ) : (
        <input
          {...props}
          type={entry.kind === 'time' ? 'time' : 'text'}
          onChange={(e) => draft.edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') draft.commit();
          }}
        />
      )}
    </Row>
  );
}
