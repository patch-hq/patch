// The call panel at the foot of the In-a-call screen (design/voice-only-app/call.html):
// the wave, the timer, the output the call is on, Mute, Call | Hands-free, End. The same
// call controls as the call strip, drawn as the panel. A call that is connecting, paused, reconnecting or failed
// says so here too, with Retry or Resume where they apply.

import React from 'react';
import { ActivityIndicator, Pressable, Text, View, type ViewInstance } from 'react-native';
import { ChevronDown, Mic, MicOff, Phone, PhoneOff, Play, RotateCw } from 'lucide-react-native';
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
import { placeCall } from './placeCall';
import { Waveform, useNow } from '../components/CallParts';
import type { MenuAnchor } from '../components/AnchoredMenu';
import {
  CallOutputMenu,
  OUTPUT_ICON,
  outputLabel,
  useCurrentCallOutput,
} from '../components/CallOutputMenu';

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

/** The panel's frame: the tinted strip at the foot of the screen. */
function PanelFrame({
  testID,
  label,
  children,
}: {
  testID: string;
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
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
      {children}
    </View>
  );
}

/** Red dot, "Call problem", and why: how the phone's call UI shows a call that went wrong. */
function ProblemHead({
  detail,
  timer,
}: {
  detail: string;
  timer: string | null;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.red }} />
        <Text
          testID="call-problem"
          style={{ flex: 1, fontFamily: fonts.bodyMedium, fontSize: 17, color: colors.red }}
        >
          Call problem
        </Text>
        {timer === null ? null : (
          <Text style={{ fontFamily: fonts.body, fontSize: 15, color: colors.ink2 }}>{timer}</Text>
        )}
      </View>
      <Text testID="call-note" style={{ fontFamily: fonts.body, fontSize: 15, color: colors.red }}>
        {detail}
      </Text>
    </View>
  );
}

/**
 * What is at the foot of a call screen when no call is on its chat: the problem the last call
 * ended with (Retry places it again; End puts the problem away) or, once a call has simply
 * ended, a Call button to ring the chat again.
 */
function IdlePanel({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const problem = useVoiceStore((s) => s.callProblem);
  const placing = useVoiceStore((s) => s.callPlacing);
  if (placing) return null;
  if (problem !== null && problem.chatId === chatId) {
    return (
      <PanelFrame testID="call-panel" label="problem">
        <ProblemHead detail={problem.detail} timer={null} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable
            testID="call-retry"
            onPress={() => void placeCall(chatId, 'call')}
            accessibilityRole="button"
            accessibilityLabel="Retry call"
            style={buttonStyle(colors.leaf)}
          >
            <RotateCw size={18} color={colors.onAccent} />
            <Text style={labelStyle(colors.onAccent)}>Retry</Text>
          </Pressable>
          <Pressable
            testID="call-end"
            onPress={() => useVoiceStore.getState().setCallProblem(null)}
            accessibilityRole="button"
            accessibilityLabel="End call"
            style={{ ...buttonStyle(colors.red), marginLeft: 'auto' }}
          >
            <PhoneOff size={18} color={colors.onAccent} />
            <Text style={labelStyle(colors.onAccent)}>End</Text>
          </Pressable>
        </View>
      </PanelFrame>
    );
  }
  return (
    <PanelFrame testID="call-panel-idle" label="ended">
      <Pressable
        testID="call-again"
        onPress={() => void placeCall(chatId, 'call')}
        accessibilityRole="button"
        accessibilityLabel="Call"
        style={{ ...buttonStyle(colors.leaf), justifyContent: 'center' }}
      >
        <Phone size={18} color={colors.onAccent} />
        <Text style={labelStyle(colors.onAccent)}>Call</Text>
      </Pressable>
    </PanelFrame>
  );
}

/**
 * Where the call's audio is, by name, and the menu of every output Android offers
 * it. Not shown before Android has reported one.
 */
function OutputButton(): React.ReactElement | null {
  const colors = useTheme();
  const current = useCurrentCallOutput();
  const pending = useVoiceStore((s) => s.callOutputPending) !== null;
  const button = React.useRef<ViewInstance>(null);
  const [menu, setMenu] = React.useState<MenuAnchor | null>(null);
  if (current === null) return null;
  const Icon = OUTPUT_ICON[current.kind];
  return (
    <>
      <Pressable
        ref={button}
        testID="call-output"
        onPress={() =>
          button.current?.measureInWindow((x, y, width, height) => setMenu({ x, y, width, height }))
        }
        accessibilityRole="button"
        accessibilityLabel={
          pending ? 'Audio output: changing' : `Audio output: ${outputLabel(current)}`
        }
        accessibilityState={{ expanded: menu !== null, busy: pending }}
        style={{ ...buttonStyle(colors.paper), maxWidth: '55%' }}
      >
        {pending ? (
          <ActivityIndicator size="small" color={colors.ink2} />
        ) : (
          <Icon size={18} color={colors.ink2} />
        )}
        <Text numberOfLines={1} style={{ ...labelStyle(colors.ink2), flexShrink: 1 }}>
          {outputLabel(current)}
        </Text>
        <ChevronDown size={16} color={colors.ink2} />
      </Pressable>
      <CallOutputMenu anchor={menu} onDismiss={() => setMenu(null)} />
    </>
  );
}

export function CallPanel({ chatId }: { chatId: string }): React.ReactElement | null {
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

  if (!session) return <IdlePanel chatId={chatId} />;
  if (session.chatId !== chatId) return null;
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
  if (failed) {
    return (
      <PanelFrame testID="call-panel" label="problem">
        <ProblemHead
          detail={direct?.status.failure ?? error}
          timer={
            connectedAt === null
              ? null
              : formatElapsed(
                  callElapsedMs({
                    startedAt: connectedAt,
                    now: reconnectingSince ?? now,
                    pausedAt,
                    pausedMs,
                  }),
                )
          }
        />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable
            testID="call-retry"
            onPress={() => void retryVoiceCall()}
            accessibilityRole="button"
            accessibilityLabel="Retry call"
            style={buttonStyle(colors.leaf)}
          >
            <RotateCw size={18} color={colors.onAccent} />
            <Text style={labelStyle(colors.onAccent)}>Retry</Text>
          </Pressable>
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
      </PanelFrame>
    );
  }
  const live = view.tint === 'live';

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
              color: colors.amber,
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
        {live ? <OutputButton /> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {paused ? (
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
