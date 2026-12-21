// What every generic row is given, and the draft rule number, text and time share.

import React from 'react';
import type { SharedSettings } from '@patch/wire';
import type { Validation } from '@patch/wire/settings';

export interface RowProps<E> {
  /** The entry's id: also the row's testID. */
  id: string;
  entry: E;
  settings: SharedSettings;
  disabled: boolean;
}

/**
 * A field edited as text: kept as a draft, committed on Enter or on leaving the field, never per
 * keystroke. An invalid draft is not sent: the field goes back to the saved text and `error` says
 * why until the next edit. A refused save also puts the saved text back.
 */
export function useDraftField<V>(
  saved: string,
  validate: (text: string) => Validation<V>,
  commit: (value: V) => Promise<boolean>,
): {
  draft: string;
  error: string | null;
  edit: (text: string) => void;
  finish: () => void;
} {
  const [draft, setDraft] = React.useState(saved);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => setDraft(saved), [saved]);
  const edit = (text: string): void => {
    setDraft(text);
    setError(null);
  };
  const finish = (): void => {
    if (draft === saved) return;
    const result = validate(draft);
    if (!result.ok) {
      setError(result.message);
      setDraft(saved);
      return;
    }
    void commit(result.value).then((ok) => {
      if (!ok) setDraft(saved);
    });
  };
  return { draft, error, edit, finish };
}
