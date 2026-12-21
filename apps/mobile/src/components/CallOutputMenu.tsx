// The call's output menu (spec/07 § The call is a phone call): every output
// Android offers the call, the one in use ticked, dropping from the button that
// opens it. The call strip and Patch Voice's call panel both open this one.

import React from 'react';
import { Cable, Headphones, Smartphone, Volume2, type LucideIcon } from 'lucide-react-native';
import { selectCallOutput } from '../lib/voiceCall';
import { useVoiceStore, type CallOutput } from '../stores/voiceStore';
import { AnchoredMenu } from './AnchoredMenu';
import type { Anchor } from '../lib/popoverPlace';

export const OUTPUT_ICON: Record<CallOutput['kind'], LucideIcon> = {
  earpiece: Smartphone,
  speaker: Volume2,
  bluetooth: Headphones,
  wired: Cable,
  other: Volume2,
};

/** What the output is called in the menu: the phone's own two by role, any other by the name Android gives it. */
export function outputLabel(o: CallOutput): string {
  return o.kind === 'earpiece' ? 'Phone' : o.kind === 'speaker' ? 'Speaker' : o.name;
}

/** The output Android has the call on, or null before it has reported one. */
export function useCurrentCallOutput(): CallOutput | null {
  const outputs = useVoiceStore((s) => s.callOutputs);
  return outputs?.outputs.find((o) => o.id === outputs.current) ?? null;
}

export function CallOutputMenu({
  anchor,
  onDismiss,
}: {
  /** The button the menu drops from; null while it is closed. */
  anchor: Anchor | null;
  onDismiss: () => void;
}): React.ReactElement | null {
  const outputs = useVoiceStore((s) => s.callOutputs);
  if (outputs === null || anchor === null) return null;
  return (
    <AnchoredMenu
      visible
      anchorTo={anchor}
      onDismiss={onDismiss}
      onSelect={selectCallOutput}
      items={outputs.outputs.map((o) => ({
        id: o.id,
        label: outputLabel(o),
        icon: OUTPUT_ICON[o.kind],
        selected: o.id === outputs.current,
        testID: `call-output-option-${o.id}`,
      }))}
    />
  );
}
