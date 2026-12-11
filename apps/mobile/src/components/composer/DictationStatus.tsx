// What the composer shows while the mic is in use or a recording is waiting on a
// retry (spec/15 § Composer): the retry chip, the live waveform and the
// listening strip with its clear control.

import React from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { formatElapsed } from '../../lib/callStatus';
import { space, textMin, typography, useTheme } from '../../lib/theme';
import { useNow, Waveform } from '../CallParts';
import { FIELD_MIC_ICON_SIZE, FIELD_MIC_SIZE, ICON_STROKE, MIC_HIT_SLOP } from './constants';
import type { useComposerDictation } from './useComposerDictation';

export function DictationStatus({
  dictation,
  editing,
}: {
  dictation: ReturnType<typeof useComposerDictation>;
  editing: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const {
    failedClip,
    micState,
    retryFailedClip,
    setFailedClip,
    dictModeOn,
    dictPending,
    stopDictationMode,
    cancelDictation,
  } = dictation;
  const edit = editing;
  return (
    <>
      {failedClip && micState === 'idle' ? (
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
            onPress={() => void retryFailedClip()}
            accessibilityRole="button"
            accessibilityLabel="Retry transcription"
          >
            <Text style={{ ...typography.label, color: colors.ink }}>Retry transcription</Text>
          </Pressable>
          <Pressable
            testID="voice-retry-discard"
            onPress={() => setFailedClip(null)}
            accessibilityRole="button"
            accessibilityLabel="Discard recording"
          >
            <Text style={{ ...typography.label, color: colors.ink3 }}>Discard</Text>
          </Pressable>
        </View>
      ) : null}

      {/* The dictation line (spec/15 § Composer): one line above the input —
          the elapsed time and the level wave while listening, a spinner while
          the words are read — with the ✕ that discards it at its right end. */}
      {dictModeOn || micState !== 'idle' ? (
        <DictationLine
          busy={micState === 'transcribing' || (dictModeOn && dictPending > 0)}
          listening={micState === 'recording' || dictModeOn}
          busyLabel={dictModeOn ? 'Sending' : 'Transcribing'}
          onClear={
            edit && !dictModeOn ? undefined : dictModeOn ? stopDictationMode : cancelDictation
          }
          clearLabel={dictModeOn ? 'Stop dictation mode' : 'Clear dictation'}
        />
      ) : null}
    </>
  );
}

/**
 * While dictating: how long it has run and the mic as a rolling waveform,
 * newest on the right — so the composer feels live as you speak.
 */
function DictationLine({
  busy,
  listening,
  busyLabel,
  onClear,
  clearLabel,
}: {
  busy: boolean;
  listening: boolean;
  busyLabel: string;
  onClear: (() => void) | undefined;
  clearLabel: string;
}): React.ReactElement {
  const colors = useTheme();
  const [startedAt] = React.useState(() => Date.now());
  const now = useNow(!busy);
  return (
    <View
      testID="dictation-line"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        marginLeft: space.xs + 2,
        height: FIELD_MIC_SIZE,
      }}
    >
      {busy ? (
        <View
          testID="dictation-waiting"
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm }}
        >
          <ActivityIndicator size="small" color={colors.ink3} />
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
          hitSlop={MIC_HIT_SLOP}
          style={({ pressed }) => ({
            width: FIELD_MIC_SIZE,
            height: FIELD_MIC_SIZE,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: FIELD_MIC_SIZE / 2,
            backgroundColor: pressed ? colors.divider : 'transparent',
          })}
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
        >
          <X size={FIELD_MIC_ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink2} />
        </Pressable>
      ) : null}
    </View>
  );
}
