// Call strip (spec/15 § Voice states — Voice call). While a call runs, one
// strip is pinned to the top of EVERY screen:
//
//   ● 1:23 ▏▎▍▌▍▎▏▎▍ (live waveform)  [speaker] [mute] [camera] [pause] [end]
//   Groq Whisper · ElevenLabs voice          $0.02   (second line)
//   On call · 1:23 · Paused · [resume] [end]
//
// Tapping the strip returns to the call's chat. The chat's own message stream
// is the transcript, so the strip carries only what the stream cannot say: the
// state of the line (connecting / thinking / failure), words in flight and the
// hands-free hint on a second line when there is something to show. The
// Call/Hands-free switch is not here — it lives in the call button's menu.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  MicOff,
  Pause,
  PhoneOff,
  Play,
  SwitchCamera,
  Timer,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react-native';
import { useVoiceStore } from '../stores/voiceStore';
import { useMicLevelStore } from '../stores/micLevelStore';
import {
  endVoiceCall,
  pauseVoiceCall,
  resumeVoiceCall,
  retryVoiceCall,
  setCallMuted,
  toggleCallSpeaker,
} from '../lib/voiceCall';
import { callModeLabel, callPhaseLabel, formatElapsed, handsFreeHint } from '../lib/callStatus';
import { fixed, fonts, radii, space, textMin, useTheme } from '../lib/theme';
import { ConnectingLabel, useNow } from './CallParts';
import { callElapsedMs, formatCallCost, formatUsd } from '@patch/wire/audio';
import { callVideoSupport, flipCallCamera, startCallCamera, stopCallVideo } from '../lib/callVideo';
import { useUiStore } from '../stores/uiStore';
import { agentWorkingLabel } from '@patch/wire/direct-call';
import type { DirectCallStatus } from '@patch/wire/direct-call-runtime';
import { errorCopy } from '@patch/wire';

/** What a direct call's line is doing, when it is not just listening. */
function directLine(status: DirectCallStatus, now: number): string {
  if (status.line === 'speaking') return 'Speaking';
  if (status.line === 'sending') return 'Thinking';
  if (status.line === 'working') return agentWorkingLabel(now - (status.workingSince ?? now));
  return 'Listening';
}

const BARS = 40;
/** The strip's round buttons. */
const CALL_BUTTON = 36;
const TICK_MS = 80;

/** Heights 0..1 of a rolling window of the mic level; the newest enters on the right. */
export function Waveform({
  active,
  color,
}: {
  active: boolean;
  color: string;
}): React.ReactElement {
  const [bars, setBars] = React.useState<number[]>(() => new Array<number>(BARS).fill(0));
  React.useEffect(() => {
    const t = setInterval(() => {
      const level = active ? useMicLevelStore.getState().level : 0;
      setBars((prev) => [...prev.slice(1), level]);
    }, TICK_MS);
    return () => clearInterval(t);
  }, [active]);
  return (
    <View
      testID="call-wave"
      accessibilityLabel="Listening"
      style={{
        flex: 1,
        height: 22,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      {bars.map((v, i) => (
        <View
          key={i}
          style={{
            width: 2,
            height: 2 + Math.min(1, Math.max(0, v)) * 20,
            borderRadius: 1,
            backgroundColor: color,
          }}
        />
      ))}
    </View>
  );
}

export function CallStrip(): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const session = useVoiceStore((s) => s.activeSession);
  const muted = useVoiceStore((s) => s.callMuted);
  const route = useVoiceStore((s) => s.callRoute);
  const phase = useVoiceStore((s) => s.callPhase);
  const mode = useVoiceStore((s) => s.callMode);
  const unaddressed = useVoiceStore((s) => s.callUnaddressed);
  const followUpUntil = useVoiceStore((s) => s.callFollowUpUntil);
  const error = useVoiceStore((s) => s.callError);
  const connectedAt = useVoiceStore((s) => s.callConnectedAt);
  const reconnectingSince = useVoiceStore((s) => s.callReconnectingSince);
  const cost = useVoiceStore((s) => s.callCost);
  const addressWord = useVoiceStore((s) => s.callAddressWord);
  const pauseReason = useVoiceStore((s) => s.callPaused);
  const paused = pauseReason !== null;
  const pausedAt = useVoiceStore((s) => s.callPausedAt);
  const pausedMs = useVoiceStore((s) => s.callPausedMs);
  const direct = useVoiceStore((s) => s.callDirect);
  const video = useVoiceStore((s) => s.callVideo);
  const warning = useVoiceStore((s) => s.callCostWarning);
  const now = useNow(session !== null && connectedAt !== null);

  if (!session) return null;

  const connecting = phase === 'connecting';
  const failed = error !== null;
  const reconnecting = reconnectingSince !== null && !failed;
  const hint = handsFreeHint(mode, addressWord);
  // The follow-up window (spec/07 § Session modes): reply without the address word, counted down.
  const followUpLeft =
    mode === 'hands-free' && followUpUntil !== null
      ? Math.max(0, Math.ceil((followUpUntil - now) / 1000))
      : 0;
  const head = failed ? (connecting ? 'Could not connect' : 'Call problem') : callModeLabel(mode);
  const headLabel =
    direct && !failed ? 'On call · direct' : mode === 'call' && !failed ? 'On call' : head;
  // A direct call's failed engine is named on the strip, and the call stays open.
  const directFailure = direct?.status.failure ?? null;
  const note =
    failed || connecting || paused
      ? null
      : directFailure !== null
        ? directFailure
        : unaddressed !== null
          ? `Heard “${unaddressed}” — not addressed, so not sent`
          : hint;

  return (
    <View
      testID="call-strip"
      style={{
        paddingLeft: space.md + 4,
        paddingRight: space.md,
        paddingTop: space.sm + 2,
        paddingBottom: space.sm,
        gap: 6,
        backgroundColor: failed ? colors.red : fixed.stripGround,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Pressable
          testID="call-strip-open"
          onPress={() => router.navigate(`/chats/${session.chatId}`)}
          accessibilityRole="button"
          accessibilityLabel={`${headLabel} — return to the call`}
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
          }}
        >
          {failed || mode !== 'call' ? (
            <Text
              testID="call-phase"
              numberOfLines={1}
              style={{
                flexShrink: 3,
                minWidth: 0,
                color: fixed.stripAccent,
                fontFamily: fonts.bodyMedium,
                fontSize: 14,
              }}
            >
              {headLabel}
            </Text>
          ) : (
            // A call that is simply on needs no words: the green dot says it.
            <View
              testID="call-phase"
              accessibilityLabel={headLabel}
              style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: fixed.stripAccent }}
            />
          )}
          {connectedAt !== null && !failed ? (
            <Text
              testID="call-timer"
              numberOfLines={1}
              style={{
                flexShrink: 0,
                color: fixed.stripOn,
                fontSize: 15,
                fontVariant: ['tabular-nums'],
                letterSpacing: 0.3,
              }}
            >
              {/* Held at the moment the line dropped until it is back. */}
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
          {paused ? (
            <Text
              testID="call-paused"
              numberOfLines={1}
              style={{ flexShrink: 0, color: fixed.stripText, fontSize: 14 }}
            >
              {pauseReason === 'held' ? 'On hold' : 'Paused'}
            </Text>
          ) : reconnecting ? (
            <ConnectingLabel color={fixed.stripText} word="Lost contact" />
          ) : connecting && !failed ? (
            <ConnectingLabel color={fixed.stripText} />
          ) : direct && direct.status.line !== 'listening' && direct.status.line !== 'hearing' ? (
            <Text
              testID="call-direct-status"
              numberOfLines={1}
              style={{
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                color: fixed.stripText,
                fontSize: 15,
              }}
            >
              {directLine(direct.status, now)}
            </Text>
          ) : phase === 'thinking' && !failed ? (
            <Text
              testID="call-working"
              numberOfLines={1}
              style={{
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                color: fixed.stripText,
                fontSize: 15,
              }}
            >
              Agent working
            </Text>
          ) : failed ? (
            <View style={{ flex: 1 }} />
          ) : mode === 'hands-free' && phase === 'transcribing' ? (
            <Text
              testID="call-hearing"
              numberOfLines={1}
              style={{
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                color: fixed.stripAccent,
                fontSize: 15,
              }}
            >
              {callPhaseLabel('transcribing')}
            </Text>
          ) : (
            <Waveform active={!muted} color={fixed.stripAccent} />
          )}
          {followUpLeft > 0 && !paused && !failed && phase !== 'speaking' ? (
            <View
              testID="call-follow-up"
              accessibilityLabel={`Reply without saying ${addressWord ?? 'the address word'}: ${followUpLeft} seconds left`}
              style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}
            >
              <Timer size={15} color={fixed.stripAccent} />
              <Text
                style={{
                  color: fixed.stripAccent,
                  fontSize: 14,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {followUpLeft}s
              </Text>
            </View>
          ) : null}
        </Pressable>
        {failed ? (
          <Pressable
            onPress={() => {
              void retryVoiceCall();
            }}
            accessibilityRole="button"
            accessibilityLabel="Retry call"
            style={{
              paddingHorizontal: space.md,
              paddingVertical: space.xs + 2,
              borderRadius: radii.md,
              backgroundColor: fixed.stripOn,
            }}
          >
            <Text style={{ color: fixed.stripGround, fontFamily: fonts.bodyMedium, fontSize: 14 }}>
              Retry
            </Text>
          </Pressable>
        ) : paused ? (
          <Pressable
            testID="call-resume"
            onPress={() => {
              resumeVoiceCall();
            }}
            accessibilityRole="button"
            accessibilityLabel="Resume call"
            hitSlop={6}
            style={{
              width: CALL_BUTTON,
              height: CALL_BUTTON,
              borderRadius: CALL_BUTTON / 2,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: fixed.stripButton,
            }}
          >
            <Play size={17} color={fixed.stripOn} />
          </Pressable>
        ) : (
          <>
            {route === 'earpiece' || route === 'speaker' ? (
              // Like a phone's dialer: earpiece ⇄ speaker, lit from what Android
              // reports. Not offered while a headset is the route.
              <Pressable
                testID="call-speaker"
                onPress={toggleCallSpeaker}
                accessibilityRole="button"
                accessibilityLabel={route === 'speaker' ? 'Speaker off' : 'Speaker on'}
                accessibilityState={{ selected: route === 'speaker' }}
                hitSlop={6}
                style={{
                  width: CALL_BUTTON,
                  height: CALL_BUTTON,
                  borderRadius: CALL_BUTTON / 2,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: route === 'speaker' ? fixed.stripOn : fixed.stripButton,
                }}
              >
                <Volume2
                  size={17}
                  color={route === 'speaker' ? fixed.stripGround : fixed.stripOn}
                />
              </Pressable>
            ) : null}
            <Pressable
              testID="call-mute"
              onPress={() => setCallMuted(!muted)}
              accessibilityRole="button"
              accessibilityLabel={muted ? 'Unmute' : 'Mute'}
              accessibilityState={{ selected: muted }}
              hitSlop={6}
              style={{
                width: CALL_BUTTON,
                height: CALL_BUTTON,
                borderRadius: CALL_BUTTON / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: muted ? fixed.stripButtonMuted : fixed.stripButton,
              }}
            >
              <MicOff size={17} color={fixed.stripOn} />
            </Pressable>
            <Pressable
              testID="call-camera-toggle"
              onPress={() => {
                const support = callVideoSupport();
                if (!support.supported)
                  useUiStore
                    .getState()
                    .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
                else if (video !== null) stopCallVideo();
                else void startCallCamera();
              }}
              accessibilityRole="button"
              accessibilityLabel={video !== null ? 'Turn camera off' : 'Turn camera on'}
              accessibilityState={{ selected: video !== null }}
              hitSlop={6}
              style={{
                width: CALL_BUTTON,
                height: CALL_BUTTON,
                borderRadius: CALL_BUTTON / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: video !== null ? fixed.stripOn : fixed.stripButton,
              }}
            >
              {video !== null ? (
                <Video size={17} color={fixed.stripGround} />
              ) : (
                <VideoOff size={17} color={fixed.stripOn} />
              )}
            </Pressable>
            {video !== null ? (
              <Pressable
                testID="call-camera-flip"
                onPress={flipCallCamera}
                accessibilityRole="button"
                accessibilityLabel="Switch camera"
                hitSlop={6}
                style={{
                  width: CALL_BUTTON,
                  height: CALL_BUTTON,
                  borderRadius: CALL_BUTTON / 2,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: fixed.stripButton,
                }}
              >
                <SwitchCamera size={17} color={fixed.stripOn} />
              </Pressable>
            ) : null}
            <Pressable
              testID="call-pause"
              onPress={() => {
                pauseVoiceCall();
              }}
              accessibilityRole="button"
              accessibilityLabel="Pause call"
              hitSlop={6}
              style={{
                width: CALL_BUTTON,
                height: CALL_BUTTON,
                borderRadius: CALL_BUTTON / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: fixed.stripButton,
              }}
            >
              <Pause size={17} color={fixed.stripOn} />
            </Pressable>
          </>
        )}
        <Pressable
          onPress={() => {
            void endVoiceCall();
          }}
          accessibilityRole="button"
          accessibilityLabel="End call"
          hitSlop={6}
          style={({ pressed }) => ({
            width: CALL_BUTTON,
            height: CALL_BUTTON,
            borderRadius: CALL_BUTTON / 2,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: failed ? fixed.stripButton : colors.red,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <PhoneOff size={17} color={fixed.stripOn} />
        </Pressable>
      </View>
      {!failed && (cost !== null || direct) ? (
        <View
          testID="call-details"
          style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
        >
          {direct ? (
            <Text
              testID="call-direct-setup"
              numberOfLines={1}
              style={{ flex: 1, color: fixed.stripText, fontSize: textMin }}
            >
              {direct.setup}
            </Text>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {cost !== null ? (
            <Text
              testID="call-cost"
              numberOfLines={1}
              style={{
                flexShrink: 0,
                color: fixed.stripText,
                fontSize: textMin,
                fontVariant: ['tabular-nums'],
              }}
            >
              {formatCallCost(cost)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {failed ? (
        <Text
          testID="call-error"
          numberOfLines={3}
          style={{ color: fixed.stripOn, fontSize: textMin }}
        >
          {error}
        </Text>
      ) : null}
      {warning !== null && !failed ? (
        <Text
          testID="call-cost-warning"
          numberOfLines={2}
          style={{ color: fixed.stripText, fontSize: textMin }}
        >
          {costWarningText(warning)}
        </Text>
      ) : null}
      {note !== null ? (
        <Text
          testID={
            directFailure !== null
              ? 'call-direct-failure'
              : unaddressed !== null
                ? 'call-unaddressed'
                : 'call-hint'
          }
          numberOfLines={2}
          style={{
            color: directFailure !== null ? fixed.stripOn : fixed.stripText,
            fontSize: textMin,
          }}
        >
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** The spend warning in a sentence (spec/07 § Spend guards): the amount passed, and when the call is about to end. */
export function costWarningText(w: {
  usd: number;
  passedUsd?: number;
  endsAtUsd?: number;
}): string {
  const passed =
    w.passedUsd === undefined
      ? `This call has cost ${formatUsd(w.usd)}.`
      : `This call has passed ${formatUsd(w.passedUsd)}.`;
  return w.endsAtUsd === undefined
    ? passed
    : `${passed} The call ends by itself at ${formatUsd(w.endsAtUsd)}.`;
}
