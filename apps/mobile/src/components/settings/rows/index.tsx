// One generic row per kind of setting, chosen by the entry.

import React from 'react';
import { SERVER_LACKS_IT, useServerLacks } from '@patch/client';
import { isDisabled, isGeneric, type SettingEntry, type SettingId } from '@patch/wire/settings';
import type { SharedSettings } from '@patch/wire';
import { Row } from '../../ui/Row';
import { ChoiceRow } from './ChoiceRow';
import { ModelRow } from './ModelRow';
import { NumberRow } from './NumberRow';
import { PromptRow } from './PromptRow';
import { TextRow } from './TextRow';
import { ToggleRow } from './ToggleRow';

/** The row for an entry the definition describes fully; null for a custom or local one. */
export function GenericRow({
  id,
  entry,
  settings,
}: {
  id: SettingId;
  entry: SettingEntry;
  settings: SharedSettings;
}): React.ReactElement | null {
  const lacks = useServerLacks(id);
  if (entry.kind === 'prompt') return <PromptRow entry={entry} />;
  if (!isGeneric(entry)) return null;
  if (lacks) return <Row testID={`${id}-row`} title={entry.label} subtitle={SERVER_LACKS_IT} />;
  const props = { id, settings, disabled: isDisabled(entry, settings) };
  switch (entry.kind) {
    case 'toggle':
      return <ToggleRow {...props} entry={entry} />;
    case 'choice':
      return <ChoiceRow {...props} entry={entry} />;
    case 'number':
      return <NumberRow {...props} entry={entry} />;
    case 'text':
    case 'time':
      return <TextRow {...props} entry={entry} />;
    case 'model':
      return <ModelRow {...props} entry={entry} />;
  }
}
