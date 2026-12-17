// The call panel at the foot of the In-a-call screen (design/voice-only-app/call.html):
// the wave, the timer, Mute, Call | Hands-free, End. The same call controls as the call
// strip, drawn as the panel. A call that is connecting, paused, reconnecting or failed
// says so here too, with Retry or Resume where they apply.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Mic, MicOff, PhoneOff, Play, RotateCw } from 'lucide-react-native';
import { callActivity, callBarView } from '@patch/wire/call-bar';
import { callElapsedMs } from '@patch/wire/audio';
import {
  endVoiceCall,
  resumeVoiceCall,
  retryVoiceCall,
  setCallMode,
  setCallMuted,
} from '../lib/voiceCall';
import { formatElapsed } from '../lib/callStatus';
import { fonts, useTheme } from '../lib/theme';
import { useVoiceStore } from '../stores/voiceStore';
import { Waveform, useNow } from '../components/CallParts';

function Seg({
  testID,
  label,
  on,
  onPress,
}: {
  testID: string;
  label: string;
  on: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 9,
        backgroundColor: on ? colors.leaf : 'transparent',
      }}
    >
      <Text
        style={{
          fontFamily: fonts.bodyMedium,
          fontSize: 15,
          color: on ? colors.onAccent : colors.ink,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function CallPanel(): React.ReactElement | null {
  const colors = useTheme();
  const session = useVoiceStore((s) => s.activeSession);
  const muted = useVoiceStore((s) => s.callMuted);
  const phase = useVoiceStore((s) => s.callPhase);
  const mode = useVoiceStore((s) => s.callMode);
  const error = useVoiceStore((s) => s.callError);
  const connectedAt = useVoiceStore((s) => s.callConnectedAt);
  const reconnectingSince = useVoiceStore((s) => s.callReconnectingSince);
  const paused = useVoiceStore((s) => s.callPaused) !== null;
  const pausedAt = useVoiceStore((s) => s.callPausedAt);
  const pausedMs = useVoiceStore((s) => s.callPausedMs);
  const direct = useVoiceStore((s) => s.callDirect);
  const now = useNow(session !== null && connectedAt !== null);

  if (!session) return null;
  const failed = error !== null;
  const view = callBarView({
    connecting: phase === 'connecting',
    reconnecting: reconnectingSince !== null && !failed,
    paused,
    failed,
    activity: callActivity({ phase, direct: direct?.status ?? null }),
    muted,
    onCallChat: true,
  });
  const live = view.tint === 'live';
  const note = direct?.status.failure ?? null;

  return (
    <View
      testID="call-panel"
      accessibilityLabel={view.tint}
      style={{
        backgroundColor: colors.accentTint,
        borderTopWidth: 1,
        borderTopColor: colors.divider,
        paddingTop: 10,
        paddingHorizontal: 12,
        paddingBottom: 12,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Waveform active={live && !muted} color={colors.leaf} />
        {view.word === null ? null : (
          <Text
            testID="call-word"
            style={{
              fontFamily: fonts.body,
              fontSize: 14,
              color: view.tint === 'lost' ? colors.red : colors.amber,
            }}
          >
            {view.word}
          </Text>
        )}
        {connectedAt !== null ? (
          <Text
            testID="call-timer"
            style={{
              fontFamily: fonts.body,
              fontSize: 15,
              color: colors.ink2,
              fontVariant: ['tabular-nums'],
            }}
          >
            {formatElapsed(
              callElapsedMs({
                startedAt: connectedAt,
                now: reconnectingSince ?? now,
                pausedAt,
                pausedMs,
              }),
            )}
          </Text>
        ) : null}
      </View>
      {note !== null ? (
        <Text
          testID="call-note"
          numberOfLines={3}
          style={{ fontFamily: fonts.body, fontSize: 14, color: colors.red }}
        >
          {note}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {failed ? (
          <Pressable
            testID="call-retry"
            onPress={() => void retryVoiceCall()}
            accessibilityRole="button"
            accessibilityLabel="Retry call"
            style={buttonStyle(colors.paper)}
          >
            <RotateCw size={18} color={colors.ink2} />
            <Text style={labelStyle(colors.ink2)}>Retry</Text>
          </Pressable>
        ) : paused ? (
          <Pressable
            testID="call-resume"
            onPress={() => void resumeVoiceCall()}
            accessibilityRole="button"
            accessibilityLabel="Resume call"
            style={buttonStyle(colors.paper)}
          >
            <Play size={18} color={colors.ink2} />
            <Text style={labelStyle(colors.ink2)}>Resume</Text>
          </Pressable>
        ) : live ? (
          <>
            <Pressable
              testID="call-mute"
              onPress={() => setCallMuted(!muted)}
              accessibilityRole="button"
              accessibilityLabel={muted ? 'Unmute' : 'Mute'}
              accessibilityState={{ selected: muted }}
              style={buttonStyle(muted ? colors.dangerTint : colors.paper)}
            >
              {muted ? (
                <MicOff size={18} color={colors.red} />
              ) : (
                <Mic size={18} color={colors.ink2} />
              )}
              <Text style={labelStyle(muted ? colors.red : colors.ink2)}>
                {muted ? 'Unmute' : 'Mute'}
              </Text>
            </Pressable>
            <View
              style={{
                flexDirection: 'row',
                backgroundColor: colors.paper,
                borderRadius: 10,
                padding: 2,
              }}
            >
              <Seg
                testID="call-mode-call"
                label="Call"
                on={mode !== 'hands-free'}
                onPress={() => setCallMode('call')}
              />
              <Seg
                testID="call-mode-hands-free"
                label="Hands-free"
                on={mode === 'hands-free'}
                onPress={() => setCallMode('hands-free')}
              />
            </View>
          </>
        ) : null}
        <Pressable
          testID="call-end"
          onPress={() => void endVoiceCall()}
          accessibilityRole="button"
          accessibilityLabel="End call"
          style={{ ...buttonStyle(colors.red), marginLeft: 'auto' }}
        >
          <PhoneOff size={18} color={colors.onAccent} />
          <Text style={labelStyle(colors.onAccent)}>End</Text>
        </Pressable>
      </View>
    </View>
  );
}

function buttonStyle(background: string) {
  return {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    minHeight: 40,
    backgroundColor: background,
  };
}
function labelStyle(color: string) {
  return { fontFamily: fonts.bodyMedium, fontSize: 15, color };
}
