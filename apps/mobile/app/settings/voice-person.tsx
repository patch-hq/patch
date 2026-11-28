// One recognised person's prompt, full screen (Settings → Voice calls → Who is speaking → Edit).

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { VoicePersonEditor } from '../../src/components/settings/VoiceProfilesSection';

export default function VoicePersonScreen(): React.ReactElement {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (typeof id !== 'string' || id === '') throw new Error('Person prompt opened with no person');
  return <VoicePersonEditor id={id} />;
}
