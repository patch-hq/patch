import React from 'react';
import {
  useChatHistoryView,
  useChatStore,
  useModelSwitchStore,
  useBrowserHandoffStore,
  type ChatEventEntry,
  type ChatRow,
} from '@patch/client';
import { ChatLevelsProvider } from './timeline/PermissionCards';
import { sendMessage } from '../../lib/outbox';
import { ContinuationDivider } from '../ContinuationDivider';
import { HandoffSignInCard } from './timeline/HandoffSignInCard';
import { FlatList, View } from 'react-native';
import { SnoozeDivider } from '../SnoozeDivider';
import { SystemLines } from './timeline/SystemLine';
import { AttemptPager } from './timeline/AttemptPager';
import { ModelSwitchRule } from './timeline/ModelSwitchRule';
import { RateLimitCard } from './timeline/RateLimitCard';
import { TimelineItem } from './timeline/TimelineItem';
import { TrackSwitcher } from './timeline/TrackSwitcher';
import type { TimelineRow } from '../../lib/transcriptRows';
import { ToolGroupItem } from './timeline/ToolGroupItem';
import { TranscriptScroll } from './useTranscriptScroll';
import { LIST_PADDING } from './rowGeometry';
import { EmptyTranscript, ScrollButtons, TurnEndDivider } from './TranscriptParts';
import { WakeHoldBubble } from './timeline/WakeHoldBubble';
import { WorkingIndicator } from './timeline/WorkingIndicator';
import { radii, useTheme } from '../../lib/theme';
import { getWs } from '../../api/ws';
import { CONTINUE_TEXT, needsYouWords, turnEndOffersContinue } from '@patch/wire';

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
  onAttemptAt,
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
  onAttemptAt: (seq: number, index: number, lastSeq: number) => void;
  scroll: TranscriptScroll;
}): React.ReactElement {
  const colors = useTheme();
  const history = useChatHistoryView(chatId);
  // A level given on a request changes what Undo can take off.
  const levelsChanged = useChatStore(
    (s) => (s.timelines[chatId] ?? []).filter((e) => e.permissionLevel !== undefined).length,
  );
  const {
    listRef,
    settled,
    highlightKey,
    showScrollToBottom,
    showToBeginning,
    callOn,
    listProps,
    waitingAt,
    goToNewest,
    goToWaiting,
    goToBeginning,
  } = scroll;
  // Continue sits on the newest end only, and not while a turn is running (as on web).
  const lastEndId = row?.chatStatus?.lastEnd?.turnId;
  const switching = useModelSwitchStore((s) => s.marks[chatId] !== undefined);
  const handoffOpen = useBrowserHandoffStore((s) => s.handoffs[chatId] !== undefined);
  const onContinue = React.useCallback(() => {
    void sendMessage(chatId, CONTINUE_TEXT, []);
  }, [chatId]);
  const onReachedTop = React.useCallback(() => getWs().loadEarlier(chatId), [chatId]);
  // Stable across renders so FlatList does not re-render every mounted cell (what makes the memo on TimelineItem bite).
  const renderItem = React.useCallback(
    ({ item }: { item: TimelineRow }): React.ReactElement => {
      if (item.kind === 'snooze') return <SnoozeDivider row={item} />;
      if (item.kind === 'turnEnd') {
        return (
          <TurnEndDivider
            text={item.text}
            canContinue={!working && item.turnId === lastEndId && turnEndOffersContinue(item)}
            onContinue={onContinue}
          />
        );
      }
      const cell =
        item.kind === 'toolRun' ? (
          <ToolGroupItem calls={item.calls} chatId={chatId} />
        ) : item.kind === 'lines' ? (
          <SystemLines entries={item.entries} chatId={chatId} />
        ) : item.kind === 'entry' ? (
          <>
            <TimelineItem
              entry={item.entry}
              {...(item.notes ? { notes: item.notes } : {})}
              chatId={chatId}
              {...(item.handoff ? { handoff: item.handoff } : {})}
              {...(item.branchPoint ? { branchPoint: item.branchPoint } : {})}
            />
            {item.tracks ? <TrackSwitcher chatId={chatId} tracks={item.tracks} /> : null}
            {item.pager && item.entry.seq !== undefined ? (
              <AttemptPager seq={item.entry.seq} pager={item.pager} onAttemptAt={onAttemptAt} />
            ) : null}
          </>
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
          style={{ backgroundColor: colors.accentTint, borderRadius: radii.radius }}
        >
          {cell}
        </View>
      );
    },
    [chatId, highlightKey, colors.accentTint, working, lastEndId, onContinue, onAttemptAt],
  );
  return (
    // Its own box, so the scroll buttons sit on the transcript and not under the dock below it.
    <View style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
      <ChatLevelsProvider chatId={chatId} changed={levelsChanged}>
        <FlatList
          ref={listRef}
          style={{ flex: 1, opacity: settled ? 1 : 0 }}
          pointerEvents={settled ? 'auto' : 'none'}
          // 'handled' lets a question card's own Pressables take the first tap while the keyboard is up.
          keyboardShouldPersistTaps="handled"
          data={rows}
          inverted
          // Inverted, the list's end is the top of the transcript: reaching it asks for the earlier page.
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
          // The list turns this slot upright through the `style` it gives the slot's own element, so that is a View.
          ListEmptyComponent={
            working ? undefined : (
              <View>
                <EmptyTranscript
                  view={history.view}
                  error={history.error}
                  onRetry={() => getWs().requestHistory(chatId, { force: true })}
                />
              </View>
            )
          }
          // On an inverted list the header slot is the bottom of the screen: the typing indicator follows the NEWEST message.
          ListHeaderComponent={
            working ||
            handoffOpen ||
            queuedEntries.length > 0 ||
            row?.continuedIn !== undefined ||
            row?.chatStatus?.limit ||
            switching ||
            row?.waitingForWakeSince != null ? (
              <View>
                <ContinuationDivider chatId={chatId} edge="end" />
                <HandoffSignInCard chatId={chatId} />
                {row ? <RateLimitCard row={row} /> : null}
                <ModelSwitchRule chatId={chatId} />
                {row ? <WakeHoldBubble row={row} /> : null}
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
      </ChatLevelsProvider>
      <ScrollButtons
        showDown={showScrollToBottom}
        showUp={showToBeginning}
        callOn={callOn}
        request={row ? needsYouWords(row) : null}
        waitingAt={waitingAt}
        onDown={goToNewest}
        onWaiting={goToWaiting}
        onUp={goToBeginning}
      />
    </View>
  );
}
