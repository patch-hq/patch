// Call strip (spec/15 § Voice states — Voice call). While a call runs, one
// strip is pinned to the top of EVERY screen:
//
//   [status] Chat title  1:23   [mute] [output] [hands-free] [camera] [pause] [end]
//
// Hands-free (experimental Voice calls switch) flips the open call between its
// two modes; the chat's ⋯ menu only starts a call. The output button shows where
// Android has the call's audio and drops a menu of every output it offers.
//
// The status icon says what the line is doing and the tint says whether it is
// up; the chat title returns to the call's chat. Tapping the timer shows the
// card with the engines and the cost. The chat's own message stream is the
// transcript, so nothing else is said here unless something is wrong.

import React from 'react';
import { ActivityIndicator, Pressable, Text, View, type ViewInstance } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Cable,
  Ear,
  Headphones,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  RotateCw,
  SwitchCamera,
  Smartphone,
  Video,
  Volume2,
  type LucideIcon,
} from 'lucide-react-native';
import {
  callActivity,
  callBarView,
  callDetailRows,
  costWarningText,
  type CallTint,
} from '@patch/wire/call-bar';
import { callElapsedMs } from '@patch/wire/audio';
import { errorCopy } from '@patch/wire';
import { useVoiceStore, type CallOutput } from '../stores/voiceStore';
import { AnchoredMenu, type MenuAnchor } from './AnchoredMenu';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import {
  endVoiceCall,
  pauseVoiceCall,
  resumeVoiceCall,
  retryVoiceCall,
  setCallMode,
  setCallMuted,
  selectCallOutput,
} from '../lib/voiceCall';
import { useExperimental } from '../stores/settingsStore';
import { callVideoSupport, flipCallCamera, startCallCamera, stopCallVideo } from '../lib/callVideo';
import { callChatHref, onCallScreen } from '../lib/appVariant';
import { callChatName, formatElapsed } from '../lib/callStatus';
import { useCurrentRoute } from '../lib/currentRoute';
import { fonts, radii, useTheme, type ThemeColors } from '../lib/theme';
import { StatusIcon, useNow } from './CallParts';

const BUTTON = 32;

type Look = 'plain' | 'on' | 'open' | 'muted' | 'end';

const OUTPUT_ICON: Record<CallOutput['kind'], LucideIcon> = {
  earpiece: Smartphone,
  speaker: Volume2,
  bluetooth: Headphones,
  wired: Cable,
  other: Volume2,
};

/** What the output is called in the menu: the phone's own two by role, any other by the name Android gives it. */
function outputLabel(o: CallOutput): string {
  return o.kind === 'earpiece' ? 'Phone' : o.kind === 'speaker' ? 'Speaker' : o.name;
}

function Round({
  testID,
  label,
  icon: Icon,
  look = 'plain',
  busy = false,
  onPress,
  buttonRef,
}: {
  testID?: string;
  label: string;
  icon: LucideIcon;
  look?: Look;
  /** A change is under way: a spinner stands in for the icon. */
  busy?: boolean;
  onPress: () => void;
  /** For a control something drops from (the output menu). */
  buttonRef?: React.Ref<ViewInstance>;
}): React.ReactElement {
  const colors = useTheme();
  const { background, color } = {
    plain: { background: 'transparent', color: colors.ink2 },
    on: { background: colors.leaf, color: colors.onAccent },
    open: { background: colors.accentSoft, color: colors.ink2 },
    muted: { background: colors.dangerTint, color: colors.red },
    end: { background: colors.red, color: colors.onAccent },
  }[look];
  return (
    <Pressable
      ref={buttonRef}
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: look === 'on' || look === 'muted' }}
      hitSlop={4}
      style={{
        width: BUTTON,
        height: BUTTON,
        borderRadius: BUTTON / 2,
        alignItems: 'center',
        justifyContent: 'center',
        marginLeft: look === 'end' ? 2 : 0,
        backgroundColor: background,
      }}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : <Icon size={18} color={color} />}
    </Pressable>
  );
}

const TINTS = (c: ThemeColors): Record<CallTint, { background: string; border: string }> => ({
  live: { background: c.accentTint, border: c.accentSoft },
  paused: { background: c.bgSoft, border: c.lineSoft },
  reconnecting: { background: c.amberTint, border: c.divider },
  lost: { background: c.dangerTint, border: c.divider },
});

export function CallStrip(): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const { pathname } = useCurrentRoute();
  const session = useVoiceStore((s) => s.activeSession);
  const muted = useVoiceStore((s) => s.callMuted);
  const outputs = useVoiceStore((s) => s.callOutputs);
  const outputPending = useVoiceStore((s) => s.callOutputPending) !== null;
  const outputButton = React.useRef<ViewInstance>(null);
  const [outputMenu, setOutputMenu] = React.useState<MenuAnchor | null>(null);
  const phase = useVoiceStore((s) => s.callPhase);
  const mode = useVoiceStore((s) => s.callMode);
  const error = useVoiceStore((s) => s.callError);
  const connectedAt = useVoiceStore((s) => s.callConnectedAt);
  const reconnectingSince = useVoiceStore((s) => s.callReconnectingSince);
  const cost = useVoiceStore((s) => s.callCost);
  const paused = useVoiceStore((s) => s.callPaused) !== null;
  const pausedAt = useVoiceStore((s) => s.callPausedAt);
  const pausedMs = useVoiceStore((s) => s.callPausedMs);
  const direct = useVoiceStore((s) => s.callDirect);
  const video = useVoiceStore((s) => s.callVideo);
  const warning = useVoiceStore((s) => s.callCostWarning);
  const row = useChatStore((s) => (session ? s.chats[session.chatId] : undefined));
  const switched = useVoiceStore((s) => s.callSwitchedTo);
  const switchedRow = useChatStore((s) => (switched ? s.chats[switched.chatId] : undefined));
  const experimental = useExperimental('experimentalCalls');
  const [detailOpen, setDetailOpen] = React.useState(false);
  const now = useNow(session !== null && connectedAt !== null);

  if (!session) return null;

  const failed = error !== null;
  const onCallChat = onCallScreen(pathname, session.chatId);
  const view = callBarView({
    connecting: phase === 'connecting',
    reconnecting: reconnectingSince !== null && !failed,
    paused,
    failed,
    activity: callActivity({ phase, direct: direct?.status ?? null }),
    muted,
    onCallChat,
    switchedTo: switched === null ? null : callChatName(switched.chatId, switchedRow),
  });
  const title = callChatName(session.chatId, row);
  const tint = TINTS(colors)[view.tint];
  const note = direct?.status.failure ?? null;
  const warningText = warning === null ? null : costWarningText(warning);
  const textStyle = { fontFamily: fonts.bodyMedium, fontSize: 15 } as const;
  const camera = video !== null || callVideoSupport().supported;
  const current = outputs?.outputs.find((o) => o.id === outputs.current) ?? null;

  return (
    <View
      testID="call-strip"
      accessibilityLabel={view.tint}
      style={{
        zIndex: 5,
        backgroundColor: tint.background,
        borderBottomWidth: 1,
        borderBottomColor: tint.border,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          minHeight: 52,
          paddingLeft: 12,
          paddingRight: 4,
          paddingVertical: 6,
        }}
      >
        <StatusIcon icon={view.statusIcon} />
        {onCallChat ? (
          <Text
            testID="call-title"
            numberOfLines={1}
            style={{ ...textStyle, flex: 1, minWidth: 0, color: colors.ink2 }}
          >
            {title}
          </Text>
        ) : (
          <Pressable
            testID="call-title"
            onPress={() => router.navigate(callChatHref(session.chatId))}
            accessibilityRole="link"
            accessibilityLabel={`Go to ${title}`}
            style={{ flex: 1, minWidth: 0 }}
          >
            <Text numberOfLines={1} style={{ ...textStyle, color: colors.ink }}>
              {title}
            </Text>
          </Pressable>
        )}
        {connectedAt !== null ? (
          <Pressable
            testID="call-timer"
            onPress={() => setDetailOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel="Call details"
            hitSlop={8}
          >
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: 14,
                color: colors.ink3,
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
          </Pressable>
        ) : null}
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
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {failed ? (
            <Round
              testID="call-retry"
              label="Retry call"
              icon={RotateCw}
              onPress={() => void retryVoiceCall()}
            />
          ) : paused ? (
            <Round
              testID="call-resume"
              label="Resume call"
              icon={Play}
              onPress={() => void resumeVoiceCall()}
            />
          ) : view.tint === 'live' ? (
            <>
              <Round
                testID="call-mute"
                label={muted ? 'Unmute' : 'Mute'}
                icon={muted ? MicOff : Mic}
                look={muted ? 'muted' : 'plain'}
                onPress={() => setCallMuted(!muted)}
              />
              {current !== null ? (
                <Round
                  buttonRef={outputButton}
                  testID="call-output"
                  label={
                    outputPending
                      ? 'Audio output: changing'
                      : `Audio output: ${outputLabel(current)}`
                  }
                  icon={OUTPUT_ICON[current.kind]}
                  busy={outputPending}
                  look={outputMenu !== null ? 'open' : 'plain'}
                  onPress={() =>
                    outputButton.current?.measureInWindow((x, y, width, height) =>
                      setOutputMenu({ x, y, width, height }),
                    )
                  }
                />
              ) : null}
              {experimental ? (
                <Round
                  testID="call-hands-free"
                  label={mode === 'hands-free' ? 'Hands-free off' : 'Hands-free on'}
                  icon={Ear}
                  look={mode === 'hands-free' ? 'on' : 'plain'}
                  onPress={() => setCallMode(mode === 'hands-free' ? 'call' : 'hands-free')}
                />
              ) : null}
              {camera ? (
                <Round
                  testID="call-camera-toggle"
                  label={video !== null ? 'Turn camera off' : 'Turn camera on'}
                  icon={Video}
                  look={video !== null ? 'on' : 'plain'}
                  onPress={() => {
                    const support = callVideoSupport();
                    if (!support.supported)
                      useUiStore
                        .getState()
                        .pushError(errorCopy.title('videoUnavailable'), { detail: support.reason });
                    else if (video !== null) stopCallVideo();
                    else void startCallCamera();
                  }}
                />
              ) : null}
              {video !== null ? (
                <Round
                  testID="call-camera-flip"
                  label="Switch camera"
                  icon={SwitchCamera}
                  onPress={flipCallCamera}
                />
              ) : null}
              <Round
                testID="call-pause"
                label="Pause call"
                icon={Pause}
                onPress={() => pauseVoiceCall()}
              />
            </>
          ) : null}
          <Round
            testID="call-end"
            label="End call"
            icon={PhoneOff}
            look="end"
            onPress={() => void endVoiceCall()}
          />
        </View>
      </View>
      {note !== null ? (
        <Text
          testID="call-note"
          numberOfLines={3}
          style={{
            ...textStyle,
            fontSize: 14,
            color: colors.red,
            paddingHorizontal: 14,
            paddingBottom: 8,
          }}
        >
          {note}
        </Text>
      ) : null}
      {warningText !== null ? (
        <Text
          testID="call-cost-warning"
          numberOfLines={2}
          style={{
            fontFamily: fonts.body,
            fontSize: 14,
            color: colors.amber,
            paddingHorizontal: 14,
            paddingBottom: 8,
          }}
        >
          {warningText}
        </Text>
      ) : null}
      {outputs !== null && outputMenu !== null ? (
        <AnchoredMenu
          visible
          anchorTo={outputMenu}
          onDismiss={() => setOutputMenu(null)}
          onSelect={selectCallOutput}
          items={outputs.outputs.map((o) => ({
            id: o.id,
            label: outputLabel(o),
            icon: OUTPUT_ICON[o.kind],
            selected: o.id === outputs.current,
            testID: `call-output-option-${o.id}`,
          }))}
        />
      ) : null}
      {detailOpen ? (
        <View
          testID="call-details"
          style={{
            position: 'absolute',
            top: 56,
            left: 12,
            right: 12,
            gap: 6,
            paddingVertical: 10,
            paddingHorizontal: 14,
            borderRadius: radii.md,
            borderWidth: 1,
            borderColor: colors.divider,
            backgroundColor: colors.bgElevated,
            elevation: 8,
            zIndex: 20,
          }}
        >
          {callDetailRows({ mode, engines: direct?.engines ?? null, cost }).map(
            ([label, value]) => (
              <View
                key={label}
                style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 14 }}
              >
                <Text style={{ fontFamily: fonts.body, fontSize: 14, color: colors.ink3 }}>
                  {label}
                </Text>
                <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.ink }}>
                  {value}
                </Text>
              </View>
            ),
          )}
        </View>
      ) : null}
    </View>
  );
}
