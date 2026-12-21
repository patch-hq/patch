// The Meetings rows no generic row can draw: which transcription keys are
// missing, and (desktop) whether speakers are named.

import { useAccountKeys, usePreference } from '@patch/client';
import type { JSX } from 'react';
import { SetupLine } from '../../components/SetupLine.js';
import { backendSetupLine } from '@patch/wire/audio';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { reenableSpeakerNames, setNamesDeclined, useMeetingSetup } from '../../lib/meetingSetup.js';
import { Toggle } from '../../components/Toggle.js';
import { Row } from './ui.js';

/** What the chosen transcription engine still needs: a key, or nothing. */
export function MeetingEngineKeysRow(): JSX.Element | null {
  const engine = usePreference((p) => p.voiceConfig.meeting);
  const accountKeys = useAccountKeys();
  const status = accountKeys === null ? null : backendSetupLine(engine, accountKeys);
  return status ? (
    <Row title="Keys" sub={<SetupLine text={status} testid="meeting-engine-keys" />} />
  ) : null;
}

/** Meeting mode: whether Patch asks for Accessibility to name who is speaking. Desktop only. */
export function MeetingNamesRow(): JSX.Element | null {
  const declined = useMeetingSetup((s) => s.namesDeclined);
  if (!getDesktopBridge()?.getMeetingPermissions) return null;
  return (
    <Row
      title="Name speakers on calls"
      sub="Reads Teams, Zoom and Meet through macOS Accessibility. Off, speakers show as Unknown."
      testid="meeting-names-row"
    >
      <Toggle
        checked={!declined}
        onChange={(next) => {
          if (next) void reenableSpeakerNames();
          else setNamesDeclined(true);
        }}
        testid="meeting-names-toggle"
      />
    </Row>
  );
}
