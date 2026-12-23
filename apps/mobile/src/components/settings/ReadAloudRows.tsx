// Settings → Read aloud: the account voice, and how fast this device reads.

import React from 'react';
import { useSilentAlertsLine, useVoiceChoices, useVoiceEngine, voiceLine } from '@patch/client';
import { READ_RATES, useReadRate } from '../../lib/readRate';
import { Row } from '../ui/Row';
import { Chips, SettingsButton } from './ui';
import { VoiceChoiceSheet } from './VoiceChoiceSheet';

/** The voice every read, alert and call uses, with Change opening the picker. */
export function ReadAloudVoice(): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const engine = useVoiceEngine();
  const choice = useVoiceChoices().find((c) => c.engine === engine);
  const silent = useSilentAlertsLine();
  return (
    <>
      <Row
        title="Voice"
        testID="read-aloud-voice-row"
        subtitle={choice && voiceLine(choice)}
        right={
          <SettingsButton testID="read-aloud-change" label="Change" onPress={() => setOpen(true)} />
        }
      >
        {open ? <VoiceChoiceSheet onClose={() => setOpen(false)} /> : null}
      </Row>
      {silent !== null ? (
        <Row title="Alerts" testID="read-aloud-silent-hosts" subtitle={silent} />
      ) : null}
    </>
  );
}

/** How fast replies are read aloud on this device. */
export function ReadAloudSpeed(): React.ReactElement {
  const rate = useReadRate((s) => s.rate);
  return (
    <Row title="Read aloud speed" testID="read-speed-row" stack>
      <Chips
        options={READ_RATES.map(String)}
        selected={String(rate)}
        labelOf={(o) => `${o}×`}
        testIDPrefix="read-speed"
        labelPrefix="Reading speed"
        onSelect={(o) => useReadRate.getState().setRate(Number(o))}
      />
    </Row>
  );
}
