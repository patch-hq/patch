// The account's key status for the meeting transcription engine chosen above it.

import { useAccountKeys } from '@patch/client';
import React from 'react';
import { backendSetupLine } from '@patch/wire/audio';
import { Row } from '../ui/Row';
import { SetupLine } from './SetupLine';
import { WithSettings } from './ui';

export function MeetingEngineKeys(): React.ReactElement {
  const accountKeys = useAccountKeys();
  return (
    <WithSettings testID="meeting-engine-keys-loading">
      {(data) => {
        const status =
          accountKeys === null
            ? null
            : backendSetupLine(data.preferences.voiceConfig.meeting, accountKeys);
        return status ? (
          <Row
            title="Transcription keys"
            subtitle={<SetupLine text={status} testID="meeting-engine-keys" />}
          />
        ) : (
          <></>
        );
      }}
    </WithSettings>
  );
}
