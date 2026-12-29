import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { fixed, fonts, space, textMin, useTheme } from '../../lib/theme';
import type { LoadView } from '@patch/client';
import type { TranscriptScroll } from './useTranscriptScroll';
import { EMPTY_STATES } from '../../lib/emptyStates';
import { NotLoaded } from '../NotLoaded';
import { EmptyChatArt } from '../EmptyChatArt';

/** The line that closes a turn, with Continue when the turn can be carried on. */
export function TurnEndDivider({
  text,
  canContinue,
  onContinue,
}: {
  text: string;
  canContinue: boolean;
  onContinue: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="turn-end-divider"
      accessibilityRole="none"
      style={{
        flexDirection: 'row',
        gap: space.md,
        alignItems: 'center',
        marginVertical: space.sm,
        paddingHorizontal: space.lg,
      }}
    >
      <Text
        testID="turn-end"
        style={{ color: colors.ink2, fontFamily: fonts.bodyMedium, fontSize: 14 }}
      >
        {text}
      </Text>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.lineSoft }} />
      {canContinue ? (
        <Pressable
          testID="turn-end-continue"
          accessibilityRole="button"
          onPress={onContinue}
          hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
        >
          <Text style={{ color: colors.leaf, fontFamily: fonts.bodyMedium, fontSize: 14 }}>
            Continue
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** What an empty transcript shows: the first page of history while it has not come, else a chat with nothing in it yet. */
export function EmptyTranscript({
  view,
  error,
  onRetry,
}: {
  view: LoadView;
  error: string | null;
  onRetry: () => void;
}): React.ReactElement {
  const colors = useTheme();
  if (view !== 'shown') {
    return <NotLoaded view={view} error={view === 'failed' ? error : null} onRetry={onRetry} />;
  }
  return (
    <View
      style={{
        alignItems: 'center',
        paddingHorizontal: space.xl,
        paddingVertical: space.xxl,
      }}
    >
      <EmptyChatArt />
      <Text
        style={{
          fontFamily: fonts.display,
          fontSize: 20,
          color: colors.ink,
          marginTop: space.md,
          textAlign: 'center',
        }}
      >
        {EMPTY_STATES.chat.title}
      </Text>
    </View>
  );
}

function FloatingButton({
  testID,
  label,
  bottom,
  onPress,
  children,
}: {
  testID: string;
  label: string;
  bottom: number;
  onPress: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        position: 'absolute',
        right: space.md,
        bottom,
        minWidth: 40,
        maxWidth: '75%',
        height: 40,
        borderRadius: 20,
        paddingHorizontal: space.sm,
        flexDirection: 'row',
        gap: space.xs,
        backgroundColor: colors.paperRaised,
        alignItems: 'center',
        justifyContent: 'center',
        elevation: 4,
        shadowColor: fixed.shadow,
        shadowOpacity: 0.15,
        shadowRadius: 4,
      }}
    >
      {children}
    </Pressable>
  );
}

/**
 * Shown only once the reader has scrolled away from the newest message (down) or the start (up). The first goes to the
 * oldest card waiting instead while that is out of view, and shows for it at the newest message too.
 */
export function ScrollButtons({
  showDown,
  showUp,
  callOn,
  request,
  waitingAt,
  onDown,
  onWaiting,
  onUp,
}: {
  showDown: boolean;
  showUp: boolean;
  callOn: boolean;
  /** What the chat is parked on (`needsYouWords`), said while that is out of view. */
  request: string | null;
  waitingAt: TranscriptScroll['waitingAt'];
  onDown: () => void;
  onWaiting: () => void;
  onUp: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const toWaiting = waitingAt === 'above' || waitingAt === 'below';
  const words = waitingAt === 'inView' ? null : request;
  const goes = toWaiting ? 'Go to what is waiting' : 'Scroll to latest message';
  const Chevron = waitingAt === 'above' ? ChevronUp : ChevronDown;
  return (
    <>
      {showDown || toWaiting ? (
        <FloatingButton
          testID="scroll-to-bottom"
          label={words ? `${words}. ${goes}` : goes}
          bottom={space.xl * 2}
          onPress={toWaiting ? onWaiting : onDown}
        >
          <Chevron size={20} color={colors.ink} />
          {words ? (
            <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.ink, fontSize: textMin }}>
              {words}
            </Text>
          ) : null}
          {callOn ? <Text style={{ color: colors.ink, fontSize: textMin }}>new</Text> : null}
        </FloatingButton>
      ) : null}
      {showUp ? (
        <FloatingButton
          testID="scroll-to-beginning"
          label="Go to beginning of chat"
          bottom={space.xl * 2 + 48}
          onPress={onUp}
        >
          <ChevronUp size={20} color={colors.ink} />
        </FloatingButton>
      ) : null}
    </>
  );
}
