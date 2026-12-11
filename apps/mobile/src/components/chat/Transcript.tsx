import React from 'react';
import type { ChatRow } from '../../stores/types';
import { CHAT_LOADING_TITLE, EMPTY_STATES } from '../../lib/emptyStates';
import { type ChatEventEntry, useChatStore } from '../../stores/chatStore';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { ContinuationDivider } from '../ContinuationDivider';
import { EmptyChatArt } from '../EmptyChatArt';
import { HandoffSignInCard } from './timeline/HandoffSignInCard';
import { FlatList, Pressable, Text, View } from 'react-native';
import { SnoozeDivider } from '../SnoozeDivider';
import { SystemLines } from './timeline/SystemLine';
import { TimelineItem } from './timeline/TimelineItem';
import type { TimelineRow } from '../../lib/transcriptRows';
import { ToolGroupItem } from './timeline/ToolGroupItem';
import { TranscriptScroll } from './useTranscriptScroll';
import { LIST_PADDING } from './rowGeometry';
import { WorkingIndicator } from './timeline/WorkingIndicator';
import { fixed, fonts, radii, space, textMin, useTheme } from '../../lib/theme';
import { getWs } from '../../api/ws';
import { useBrowserHandoffStore } from '../../stores/browserHandoffStore';
import { CONTINUE_TEXT, turnEndOffersContinue } from '@patch/wire';
import { sendMessage } from '../../lib/outbox';

// Hoisted so the style object identity is stable: an inline literal is a new prop every render.
const LIST_CONTENT_STYLE = { padding: LIST_PADDING, flexGrow: 1 } as const;

// A reader scrolled back through history keeps the row they are on: whatever changes size between it and the
// newest end (a row laid out for the first time, the working indicator, a new message) moves the list instead.
const KEEP_READING_POSITION = { minIndexForVisible: 0 } as const;

// Older history is asked for when the reader is this many screens from the end of what is held: a fling covers
// that faster than a page can arrive.
const PREFETCH_SCREENS = 3;

const keyExtractor = (r: TimelineRow): string => r.key;

/** The inverted list of timeline rows with its working indicator, queued turns, empty state and floating scroll buttons. */
export function Transcript({
  chatId,
  row,
  rows,
  working,
  queuedEntries,
  queuedEdit,
  onQueuedDraft,
  onEditQueued,
  scroll,
}: {
  chatId: string;
  row: ChatRow | undefined;
  /** Newest first. */
  rows: TimelineRow[];
  working: boolean;
  queuedEntries: ChatEventEntry[];
  queuedEdit: { localId: string; text: string } | null;
  onQueuedDraft: (localId: string, text: string | null) => void;
  onEditQueued: (entry: ChatEventEntry, text: string) => void;
  scroll: TranscriptScroll;
}): React.ReactElement {
  const colors = useTheme();
  const replaying = useChatStore((s) => s.replaying[chatId] === true);
  const {
    listRef,
    settled,
    highlightKey,
    showScrollToBottom,
    showToBeginning,
    callOn,
    listProps,
    goToNewest,
    goToBeginning,
  } = scroll;
  // Continue sits on the newest end only, and not while a turn is running (as on web).
  const lastEndId = row?.chatStatus?.lastEnd?.turnId;
  const handoffOpen = useBrowserHandoffStore((s) => s.handoffs[chatId] !== undefined);
  const onContinue = React.useCallback(() => {
    void sendMessage(chatId, CONTINUE_TEXT, []);
  }, [chatId]);
  const onReachedTop = React.useCallback(() => getWs().loadEarlier(chatId), [chatId]);
  // Stable across renders so FlatList does not re-render every mounted cell (what makes the memo on TimelineItem bite).
  const renderItem = React.useCallback(
    ({ item }: { item: TimelineRow }): React.ReactElement => {
      if (item.kind === 'snooze') return <SnoozeDivider record={item.record} />;
      if (item.kind === 'turnEnd') {
        const canContinue = !working && item.turnId === lastEndId && turnEndOffersContinue(item);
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
              {item.text}
            </Text>
            <View style={{ flex: 1, height: 1, backgroundColor: colors.divider }} />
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
      const cell =
        item.kind === 'toolRun' ? (
          <ToolGroupItem calls={item.calls} chatId={chatId} />
        ) : item.kind === 'lines' ? (
          <SystemLines entries={item.entries} chatId={chatId} />
        ) : item.kind === 'entry' ? (
          <TimelineItem
            entry={item.entry}
            chatId={chatId}
            {...(item.handoff ? { handoff: item.handoff } : {})}
            {...(item.branchPoint ? { branchPoint: item.branchPoint } : {})}
          />
        ) : (
          <TimelineItem
            entry={item.call}
            chatId={chatId}
            result={item.result}
            {...(item.kind === 'sentTo' ? { sendTargets: item.targets } : {})}
          />
        );
      if (item.key !== highlightKey) return cell;
      return (
        <View
          testID="jump-highlight"
          style={{ backgroundColor: colors.accentTint, borderRadius: radii.md }}
        >
          {cell}
        </View>
      );
    },
    [
      chatId,
      highlightKey,
      colors.accentTint,
      working,
      lastEndId,
      onContinue,
      colors.ink2,
      colors.divider,
      colors.leaf,
    ],
  );
  return (
    <>
      <FlatList
        ref={listRef}
        style={{ flex: 1, opacity: settled ? 1 : 0 }}
        pointerEvents={settled ? 'auto' : 'none'}
        // 'handled' lets a question card's own Pressables take the first tap while the keyboard is up (the
        // default only dismisses the keyboard).
        keyboardShouldPersistTaps="handled"
        data={rows}
        inverted
        // Inverted, the list's end is the top of the transcript: reaching it asks for the earlier page (spec/05 § Loading).
        onEndReached={onReachedTop}
        onEndReachedThreshold={PREFETCH_SCREENS}
        maintainVisibleContentPosition={showScrollToBottom ? KEEP_READING_POSITION : undefined}
        ListFooterComponent={<ContinuationDivider chatId={chatId} edge="start" />}
        keyExtractor={keyExtractor}
        contentContainerStyle={LIST_CONTENT_STYLE}
        renderItem={renderItem}
        {...listProps}
        scrollEventThrottle={16}
        // A long transcript is thousands of rows, each possibly a markdown document: mount only what one viewport
        // needs. removeClippedSubviews is deliberately NOT set; it drops real content on Android.
        initialNumToRender={20}
        maxToRenderPerBatch={10}
        updateCellsBatchingPeriod={50}
        // windowSize covers a handful of screens either side of view; the default (21) pre-mounts the rest of a
        // long chat in the background and visibly slows Android.
        windowSize={5}
        ListEmptyComponent={
          working ? undefined : (
            // spec/15 § Empty states — the illustration and title only.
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
                  fontFamily: fonts.brand,
                  fontSize: 20,
                  color: colors.ink,
                  marginTop: space.md,
                  textAlign: 'center',
                }}
              >
                {replaying ? CHAT_LOADING_TITLE : EMPTY_STATES.chat.title}
              </Text>
            </View>
          )
        }
        // On an inverted list the header slot is the bottom of the screen: the typing indicator follows the NEWEST message.
        ListHeaderComponent={
          working || handoffOpen || queuedEntries.length > 0 || row?.continuedIn !== undefined ? (
            <View>
              <ContinuationDivider chatId={chatId} edge="end" />
              <HandoffSignInCard chatId={chatId} />
              {working ? <WorkingIndicator /> : null}
              {queuedEntries.map((entry, i) => (
                <TimelineItem
                  key={`q-${entry.localId ?? entry.seq}`}
                  entry={entry}
                  chatId={chatId}
                  queuePos={i + 1}
                  {...(queuedEdit !== null && entry.localId === queuedEdit.localId
                    ? { queuedDraft: queuedEdit.text }
                    : {})}
                  onQueuedDraft={onQueuedDraft}
                  onEditQueued={onEditQueued}
                />
              ))}
            </View>
          ) : undefined
        }
      />
      {/* Shown only once the user has scrolled away from the newest message. */}
      {showScrollToBottom ? (
        <Pressable
          testID="scroll-to-bottom"
          accessibilityRole="button"
          accessibilityLabel="Scroll to latest message"
          onPress={goToNewest}
          style={{
            position: 'absolute',
            right: space.md,
            bottom: space.xl * 2,
            minWidth: 40,
            height: 40,
            borderRadius: 20,
            paddingHorizontal: callOn ? 10 : 0,
            flexDirection: 'row',
            gap: 4,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.divider,
            alignItems: 'center',
            justifyContent: 'center',
            elevation: 4,
            shadowColor: fixed.shadow,
            shadowOpacity: 0.15,
            shadowRadius: 4,
          }}
        >
          <ChevronDown size={20} color={colors.ink} />
          {callOn ? <Text style={{ color: colors.ink, fontSize: textMin }}>new</Text> : null}
        </Pressable>
      ) : null}
      {showToBeginning ? (
        <Pressable
          testID="scroll-to-beginning"
          accessibilityRole="button"
          accessibilityLabel="Go to beginning of chat"
          onPress={goToBeginning}
          style={{
            position: 'absolute',
            right: space.md,
            bottom: space.xl * 2 + 48,
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.divider,
            alignItems: 'center',
            justifyContent: 'center',
            elevation: 4,
            shadowColor: fixed.shadow,
            shadowOpacity: 0.15,
            shadowRadius: 4,
          }}
        >
          <ChevronUp size={20} color={colors.ink} />
        </Pressable>
      ) : null}
    </>
  );
}
