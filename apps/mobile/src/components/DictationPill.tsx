// The floating pill that shows a dictation whose words are going somewhere not
// on screen (spec/07 § Dictation into the composer — When the input is off
// screen; spec/15 § Dictation pill). Modelled on web's dictation pop-up: a dark
// pill with the live words — settled ones bright, the newest three dimmer —
// scrolled so the newest are always in sight. ✕ discards the dictation and
// Send sends it once the words have landed (a new-chat draft has to be opened
// to send); tapping anywhere else goes back to the chat or draft the dictation
// started in, whose input takes it over, and it can be dragged anywhere out of
// the way. It appears only while that input is not showing, and goes the
// moment it is back.

import React from 'react';
import { Pressable, ScrollView, Text, View, type ScrollViewInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { Mic, RotateCcw, Send, X, type LucideIcon } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFollowEnd } from '../lib/followEnd';
import { dictationSession, useDictationSessionStore } from '../lib/dictationSession';
import { useVoiceStore } from '../stores/voiceStore';
import { useLinkDown, splitLiveWords } from '@patch/client';
import { openDictationTarget } from '../lib/dictationTarget';
import { fixed, fonts, radii, space, textMin } from '../lib/theme';

export function DictationPill(): React.ReactElement | null {
  const session = useDictationSessionStore((s) => s.session);
  const covered = useDictationSessionStore(
    (s) => s.session !== null && (s.shown[s.session.target.key] ?? 0) === 0,
  );
  // A voice note being sent has its own overlay: the two never show the same thing at once.
  const overlayHasIt = useVoiceStore(
    (v) => v.voiceNoteState === 'sending' && v.voiceNoteChatId === session?.target.key,
  );
  const waiting = useLinkDown();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Dragged anywhere on screen; it stays where it was put for the app's life.
  const [offset, setOffset] = React.useState({ x: 0, y: 0 });
  const drag = React.useRef({ startX: 0, startY: 0, baseX: 0, baseY: 0 });
  const scroll = React.useRef<ScrollViewInstance>(null);
  const follow = useFollowEnd(scroll);
  if (!session || !covered || (session.recording?.note && overlayHasIt)) return null;

  const listening = session.phase === 'listening';
  const { settled, fresh } = splitLiveWords(session.partial);
  return (
    <View
      testID="dictation-pill-drag"
      pointerEvents="box-none"
      // A tap still opens the target; only a real drag moves the pill.
      onMoveShouldSetResponderCapture={(e) => {
        const d = drag.current;
        if (d.startX === 0 && d.startY === 0) return false;
        return (
          Math.abs(e.nativeEvent.pageX - d.startX) + Math.abs(e.nativeEvent.pageY - d.startY) > 6
        );
      }}
      onStartShouldSetResponderCapture={(e) => {
        drag.current = {
          startX: e.nativeEvent.pageX,
          startY: e.nativeEvent.pageY,
          baseX: offset.x,
          baseY: offset.y,
        };
        return false;
      }}
      onResponderMove={(e) => {
        const d = drag.current;
        setOffset({
          x: d.baseX + e.nativeEvent.pageX - d.startX,
          y: d.baseY + e.nativeEvent.pageY - d.startY,
        });
      }}
      onResponderRelease={() => {
        drag.current = { startX: 0, startY: 0, baseX: 0, baseY: 0 };
      }}
      style={{
        position: 'absolute',
        left: space.md,
        right: space.md,
        bottom: insets.bottom + 96,
        transform: [{ translateX: offset.x }, { translateY: offset.y }],
      }}
    >
      <Pressable
        testID="dictation-pill"
        accessibilityRole="button"
        accessibilityLabel={`Dictating into ${session.target.label}. Open it.`}
        onPress={() => openDictationTarget(session.target, router)}
        style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: space.sm,
          borderRadius: radii.lg,
          backgroundColor: fixed.stripGround,
          paddingVertical: space.sm,
          paddingHorizontal: space.md,
        }}
      >
        <View style={{ paddingTop: 2 }}>
          <Mic size={20} color={listening ? fixed.stripAccent : fixed.stripText} />
        </View>
        <View style={{ flex: 1 }}>
          {/* The newest words are what matter: it scrolls to the end as they come. */}
          <ScrollView
            ref={scroll}
            style={{ maxHeight: PILL_TEXT_MAX_HEIGHT }}
            onContentSizeChange={follow}
            onLayout={follow}
            showsVerticalScrollIndicator={false}
          >
            <Text
              testID="dictation-pill-text"
              style={{ color: fixed.onShade, fontFamily: fonts.body, fontSize: 16 }}
            >
              {session.phase === 'error' ? (
                session.unread?.kind === 'waiting' ? (
                  (session.error ?? '')
                ) : (
                  `${session.sendAfter ? 'Not sent' : 'Not read'}: ${session.error ?? ''}`
                )
              ) : session.partial === '' ? (
                <Text style={{ color: fixed.onShade2 }}>
                  {session.phase === 'transcribing'
                    ? waiting
                      ? 'Waiting for connection'
                      : 'Transcribing…'
                    : 'Listening…'}
                </Text>
              ) : (
                <>
                  {settled}
                  {settled && fresh ? ' ' : ''}
                  <Text style={{ color: fixed.onShade2 }}>{fresh}</Text>
                </>
              )}
            </Text>
          </ScrollView>
          <Text
            numberOfLines={1}
            style={{ color: fixed.stripText, fontFamily: fonts.body, fontSize: textMin }}
          >
            Into {session.target.label}
          </Text>
        </View>
        <PillButton
          testID="dictation-pill-cancel"
          label="Cancel dictation"
          Icon={X}
          onPress={dictationSession.cancel}
        />
        {session.unread?.kind === 'refused' ? (
          <PillButton
            testID="dictation-pill-retry"
            label="Try again"
            Icon={RotateCcw}
            onPress={() => void dictationSession.retry()}
          />
        ) : null}
        {session.target.draft || session.phase === 'error' || session.sendAfter ? null : (
          <PillButton
            testID="dictation-pill-send"
            label={`Send to ${session.target.label}`}
            Icon={Send}
            onPress={dictationSession.requestSend}
            accent
          />
        )}
      </Pressable>
    </View>
  );
}

function PillButton({
  testID,
  label,
  Icon,
  onPress,
  accent = false,
}: {
  testID: string;
  label: string;
  Icon: LucideIcon;
  onPress: () => void;
  accent?: boolean;
}): React.ReactElement {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={{
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: accent ? fixed.stripAccent : fixed.stripButton,
      }}
    >
      <Icon size={20} color={accent ? fixed.stripGround : fixed.onShade} />
    </Pressable>
  );
}

/** About five lines of words; older ones scroll up out of sight. */
const PILL_TEXT_MAX_HEIGHT = 120;
