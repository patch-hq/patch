import React from 'react';
import { useRouter, type Href } from 'expo-router';
import { AnchoredMenu } from '../AnchoredMenu';
import { usePopover } from '../ui/Popover';
import { FieldMic } from './FieldMic';
import type { useDictation } from './useDictation';

/** The mic in the field's bottom-right corner: tap toggles, hold opens the dictation menu. */
export function MicButton({
  dictation,
  shown,
}: {
  dictation: ReturnType<typeof useDictation>;
  /** Hidden while dictation is not enabled; the menu stays mounted so a press in flight can finish. */
  shown: boolean;
}): React.ReactElement {
  const router = useRouter();
  const menu = usePopover();
  const { micState, dictModeOn } = dictation;
  const listening = micState === 'recording' || dictModeOn;
  return (
    <>
      {shown ? (
        <FieldMic
          ref={menu.ref}
          state={micState}
          listening={listening}
          label="Dictate into message"
          testID="composer-mic"
          onPress={() => {
            if (micState === 'transcribing') return;
            if (dictModeOn) dictation.stopDictationMode();
            else if (micState !== 'idle') void dictation.commitDictation();
            else dictation.beginDictation();
          }}
          onLongPress={() => {
            if (dictModeOn) dictation.stopDictationMode();
            else if (micState === 'idle') menu.open();
          }}
        />
      ) : null}
      <AnchoredMenu
        of={menu}
        items={[
          { id: 'keep-dictating', label: 'Keep dictating', testID: 'mic-menu-keep-dictating' },
          {
            id: 'dictation-settings',
            label: 'Dictation settings',
            testID: 'mic-menu-dictation-settings',
          },
        ]}
        onSelect={(id) => {
          if (id === 'keep-dictating') dictation.startDictMode();
          else if (id === 'dictation-settings') router.push('/settings/dictation' as Href);
        }}
      />
    </>
  );
}
