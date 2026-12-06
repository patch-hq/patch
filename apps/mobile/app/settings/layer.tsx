// A layer Patch adds to Claude Code, full screen: the Patch tools prompt, the
// System prompt override or the goal judge prompt (Settings → Agent → Layers
// added to Claude Code → Edit). All shared settings (spec/01 § Settings), so no
// host is named.

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import {
  LayerEditor,
  TEXT_PROMPTS,
  type Layer,
} from '../../src/components/settings/AgentBehaviorSection';

// Every text prompt is editable here, so the list is derived from TEXT_PROMPTS
// rather than kept by hand (a hand-kept list went stale and crashed the editor).
const LAYERS: readonly Layer[] = [
  'tools',
  'system',
  ...(Object.keys(TEXT_PROMPTS) as (keyof typeof TEXT_PROMPTS)[]),
];

export default function LayerEditorScreen(): React.ReactElement {
  const { layer } = useLocalSearchParams<{ layer: string }>();
  const which = LAYERS.find((l) => l === layer);
  if (which === undefined) throw new Error(`Layer editor opened for an unknown layer: ${layer}`);
  return <LayerEditor layer={which} />;
}
