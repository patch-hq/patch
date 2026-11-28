// A layer Patch adds to Claude Code, full screen: the Patch tools prompt, the
// System prompt override or the goal judge prompt (Settings → Agent → Layers
// added to Claude Code → Edit). All shared settings (spec/01 § Settings), so no
// host is named.

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { LayerEditor, type Layer } from '../../src/components/settings/AgentBehaviorSection';

const LAYERS: readonly Layer[] = [
  'tools',
  'system',
  'goal-judge',
  'link-summary',
  'watch-check-in',
  'manager',
  'manager-voice',
  'job-autonomy',
  'voice-device',
  'voice-guest',
  'voice-instructions',
  'voice-relay-handoff-answer',
  'voice-relay-chat-reply',
  'voice-relay-unprompted',
  'voice-relay-failure',
  'question-expired',
  'meeting-now',
  'meeting-notes',
  'meeting-actions',
];

export default function LayerEditorScreen(): React.ReactElement {
  const { layer } = useLocalSearchParams<{ layer: string }>();
  const which = LAYERS.find((l) => l === layer);
  if (which === undefined) throw new Error(`Layer editor opened for an unknown layer: ${layer}`);
  return <LayerEditor layer={which} />;
}
