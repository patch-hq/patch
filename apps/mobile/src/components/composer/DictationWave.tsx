import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { formatElapsed } from '../../lib/callStatus';
import { space, textMin, typography, useTheme } from '../../lib/theme';
import { Waveform } from '../CallParts';
import { FIELD_BUTTON_SIZE, ICON_SIZE, ICON_STROKE } from './metrics';
import { useNow } from '@patch/client';
import { Spinner } from '../ui/Spinner';

/** While dictating: how long it has run and the mic as a rolling waveform, or a spinner while the words are read. */
export function DictationWave({
  busy,
  listening,
  busyLabel,
  onClear,
  clearLabel,
  since,
  notice,
}: {
  busy: boolean;
  listening: boolean;
  busyLabel: string;
  onClear: (() => void) | undefined;
  clearLabel: string;
  /** When the dictation began, if it began before this line was drawn (another composer started it). */
  since?: number | undefined;
  /** Why the live words have stopped while the recording goes on. */
  notice?: string | null | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const [drawnAt] = React.useState(() => Date.now());
  const startedAt = since ?? drawnAt;
  const now = useNow(!busy);
  return (
    <>
      {notice ? (
        <Text
          testID="dictation-notice"
          accessibilityLiveRegion="polite"
          style={{ color: colors.red, fontSize: textMin, marginLeft: space.xs + 2 }}
        >
          {notice}
        </Text>
      ) : null}
      <View
        testID="dictation-line"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          marginLeft: space.xs + 2,
          height: FIELD_BUTTON_SIZE,
        }}
      >
        {busy ? (
          <View
            testID="dictation-waiting"
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm }}
          >
            <Spinner color={colors.ink3} />
            <Text style={{ color: colors.ink3, fontSize: textMin }}>{busyLabel}</Text>
          </View>
        ) : (
          <View
            testID="dictation-level"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm }}
          >
            <Text
              testID="dictation-elapsed"
              style={{ color: colors.ink3, fontSize: textMin, fontVariant: ['tabular-nums'] }}
            >
              {formatElapsed(now - startedAt)}
            </Text>
            <Waveform active={listening} color={colors.red} />
          </View>
        )}
        {onClear ? (
          <Pressable
            testID="dictation-cancel"
            onPress={onClear}
            hitSlop={12}
            style={({ pressed }) => ({
              width: FIELD_BUTTON_SIZE,
              height: FIELD_BUTTON_SIZE,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: FIELD_BUTTON_SIZE / 2,
              backgroundColor: pressed ? colors.divider : 'transparent',
            })}
            accessibilityRole="button"
            accessibilityLabel={clearLabel}
          >
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink2} />
          </Pressable>
        ) : null}
      </View>
    </>
  );
}

/** A recording whose transcription failed, kept for another try. */
export function RetryClip({
  onRetry,
  onDiscard,
}: {
  onRetry(): void;
  onDiscard(): void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="voice-retry"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingHorizontal: space.xs,
      }}
    >
      <Pressable
        testID="voice-retry-button"
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel="Retry transcription"
      >
        <Text style={{ ...typography.label, color: colors.ink }}>Retry transcription</Text>
      </Pressable>
      <Pressable
        testID="voice-retry-discard"
        onPress={onDiscard}
        accessibilityRole="button"
        accessibilityLabel="Discard recording"
      >
        <Text style={{ ...typography.label, color: colors.ink3 }}>Discard</Text>
      </Pressable>
    </View>
  );
}
