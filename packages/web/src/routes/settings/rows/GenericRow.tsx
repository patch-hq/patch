import type { JSX } from 'react';
import { type GenericEntry, type SettingId } from '@patch/wire/settings';
import { SERVER_LACKS_IT, useServerLacks } from '@patch/client';
import { Row } from '../ui.js';
import { ChoiceRow } from './ChoiceRow.js';
import { ModelRow } from './ModelRow.js';
import { NumberRow } from './NumberRow.js';
import { TextRow } from './TextRow.js';
import { ToggleRow } from './ToggleRow.js';
import { useEntry } from './useEntry.js';

/** The row for one generic entry, by its kind. */
export function GenericRow({ id, entry }: { id: SettingId; entry: GenericEntry }): JSX.Element {
  const state = useEntry(id, entry);
  const lacks = useServerLacks(id);
  if (lacks) return <Row title={entry.label} sub={SERVER_LACKS_IT} testid={`${id}-row`} />;
  switch (entry.kind) {
    case 'toggle':
      return <ToggleRow {...state} entry={entry} />;
    case 'choice':
      return <ChoiceRow {...state} entry={entry} />;
    case 'number':
      return <NumberRow {...state} entry={entry} />;
    case 'text':
    case 'time':
      return <TextRow {...state} entry={entry} />;
    case 'model':
      return <ModelRow {...state} entry={entry} />;
  }
}
