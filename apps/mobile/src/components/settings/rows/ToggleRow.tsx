import React from 'react';
import { hintOf, readValue, writeValue, type ToggleEntry } from '@patch/wire/settings';
import { Row } from '../../ui/Row';
import { saveSettings } from '@patch/client';
import { ToggleSwitch } from '../ui';
import { VoiceChoiceSheet } from '../VoiceChoiceSheet';
import type { RowProps } from './shared';

/** What a switch with a `setup` opens when turned on; the sheet saves the setting itself. */
const SETUP_SHEETS = { voice: VoiceChoiceSheet } as const;

export function ToggleRow({
  id,
  entry,
  settings,
  disabled,
}: RowProps<ToggleEntry>): React.ReactElement {
  const [setting, setSetting] = React.useState(false);
  const Setup = entry.setup === undefined ? undefined : SETUP_SHEETS[entry.setup];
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
          onChange={(on) => {
            if (on && Setup) setSetting(true);
            else void saveSettings(entry.label, writeValue(entry, settings, on));
          }}
        />
      }
    >
      {setting && Setup ? <Setup onClose={() => setSetting(false)} /> : null}
    </Row>
  );
}
