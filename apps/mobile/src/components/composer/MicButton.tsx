import React from 'react';
import { Pressable, View } from 'react-native';
import { Mic } from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import { COMPOSER_MIN_HEIGHT } from '../../lib/composerHeight';
import { warmDictation } from '../../lib/dictation';
import { useLinkDown } from '@patch/client';
import { useTheme } from '../../lib/theme';
import { AnchoredMenu } from '../AnchoredMenu';
import { usePopover } from '../ui/Popover';
import { ListeningRing } from './ListeningRing';
import {
  FIELD_BUTTON_SIZE,
  FIELD_CONTROL_HIT_SLOP,
  FIELD_PAD_SIDE,
  ICON_SIZE,
  ICON_STROKE,
} from './metrics';
import type { useDictation } from './useDictation';

/**
 * How far the finger may wander during a press before React Native calls the
 * press rect left. Far wider than the button: a hold-to-talk lasts as long as a
 * sentence and the finger moves over that time.
 */
const PRESS_RETENTION = 80;

/** The mic in the field's bottom-right corner: tap toggles, hold opens the dictation menu. */
export function MicButton({
  dictation,
  shown,
  disabled: cannotStart,
  disabledReason,
}: {
  dictation: ReturnType<typeof useDictation>;
  /** Hidden while dictation is not enabled; the menu stays mounted so a press in flight can finish. */
  shown: boolean;
  /** No host to dictate to. A recording already going can still be stopped. */
  disabled: boolean;
  disabledReason: string | null;
}): React.ReactElement {
  const colors = useTheme();
  const waiting = useLinkDown();
  const router = useRouter();
  const menu = usePopover();
  const { micState, dictModeOn } = dictation;
  const listening = micState === 'recording' || dictModeOn;
  const disabled = cannotStart && !listening;
  return (
    <>
      {shown ? (
        <Pressable
          ref={menu.ref}
          onPressIn={() => {
            // Lands ~350ms before onLongPress: a second chance to warm the audio
            // plane if the mount-time attempt ran before the permission existed.
            if (!disabled) void warmDictation().catch(() => undefined);
          }}
          onPress={() => {
            if (disabled || micState === 'transcribing') return;
            if (dictModeOn) dictation.stopDictationMode();
            else if (micState !== 'idle') void dictation.commitDictation();
            else dictation.beginDictation();
          }}
          onLongPress={() => {
            if (disabled) return;
            if (dictModeOn) dictation.stopDictationMode();
            else if (micState === 'idle') menu.open();
          }}
          // Never `disabled`: a disabled Pressable lets the tap fall through to the
          // text field, which brings the keyboard up, the thing dictation must never do.
          delayLongPress={350}
          hitSlop={FIELD_CONTROL_HIT_SLOP}
          pressRetentionOffset={PRESS_RETENTION}
          testID="composer-mic"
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
          accessibilityState={{ disabled: disabled || micState === 'transcribing' }}
          accessibilityLabel={
            disabled
              ? `Dictate unavailable — ${disabledReason ?? 'disconnected'}`
              : micState === 'transcribing'
                ? waiting
                  ? 'Waiting for connection'
                  : 'Transcribing…'
                : 'Dictate into message'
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
                color={
                  disabled || micState === 'transcribing'
                    ? colors.inkFaint
                    : listening
                      ? colors.red
                      : colors.ink3
                }
              />
            </View>
          )}
        </Pressable>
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
