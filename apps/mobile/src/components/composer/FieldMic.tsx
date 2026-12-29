import React from 'react';
import { Pressable, View, type ViewInstance } from 'react-native';
import { Mic } from 'lucide-react-native';
import { useLinkDown } from '@patch/client';
import { COMPOSER_MIN_HEIGHT } from '../../lib/composerHeight';
import { warmDictation } from '../../lib/dictation';
import { useTheme } from '../../lib/theme';
import { ListeningRing } from './ListeningRing';
import {
  FIELD_BUTTON_SIZE,
  FIELD_CONTROL_HIT_SLOP,
  FIELD_PAD_SIDE,
  ICON_SIZE,
  ICON_STROKE,
} from './metrics';
import type { MicState } from './useDictation';

/**
 * How far the finger may wander during a press before React Native calls the
 * press rect left. Far wider than the button: a hold-to-talk lasts as long as a
 * sentence and the finger moves over that time.
 */
const PRESS_RETENTION = 80;

/** The mic drawn in the bottom-right corner of any box that takes dictation. */
export function FieldMic({
  ref,
  state,
  listening,
  label,
  testID,
  onPress,
  onLongPress,
}: {
  ref?: React.Ref<ViewInstance>;
  state: MicState;
  listening: boolean;
  label: string;
  testID: string;
  onPress(): void;
  onLongPress?(): void;
}): React.ReactElement {
  const colors = useTheme();
  const waiting = useLinkDown();
  const transcribing = state === 'transcribing';
  return (
    <Pressable
      ref={ref}
      onPressIn={() => {
        // Lands ~350ms before onLongPress: a second chance to warm the audio
        // plane if the mount-time attempt ran before the permission existed.
        void warmDictation().catch(() => undefined);
      }}
      onPress={onPress}
      onLongPress={onLongPress}
      // Never `disabled`: a disabled Pressable lets the tap fall through to the
      // text field, which brings the keyboard up, the thing dictation must never do.
      delayLongPress={350}
      hitSlop={FIELD_CONTROL_HIT_SLOP}
      pressRetentionOffset={PRESS_RETENTION}
      testID={testID}
      style={{
        position: 'absolute',
        right: 0,
        bottom: 0,
        width: FIELD_PAD_SIDE,
        height: COMPOSER_MIN_HEIGHT,
        alignItems: 'center',
        justifyContent: 'center',
      }}
      accessibilityRole="button"
      accessibilityState={{ disabled: transcribing }}
      accessibilityLabel={
        transcribing ? (waiting ? 'Waiting for connection' : 'Transcribing…') : label
      }
    >
      {({ pressed }) => (
        <View
          style={{
            width: FIELD_BUTTON_SIZE,
            height: FIELD_BUTTON_SIZE,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: FIELD_BUTTON_SIZE / 2,
            backgroundColor: pressed ? colors.divider : 'transparent',
          }}
        >
          <ListeningRing active={listening} color={colors.red} />
          <Mic
            size={ICON_SIZE}
            strokeWidth={ICON_STROKE}
            color={transcribing ? colors.inkFaint : listening ? colors.red : colors.ink3}
          />
        </View>
      )}
    </Pressable>
  );
}
