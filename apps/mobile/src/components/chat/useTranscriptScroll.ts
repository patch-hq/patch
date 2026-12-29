import React from 'react';
import { type ChatEventEntry, type WaitingCards, isDictatedSend } from '@patch/client';
import {
  FlatList,
  Keyboard,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { JUMP_HIGHLIGHT_MS, JUMP_WAIT_MS, rowIndexForSeq } from '../../lib/chatJump';
import { type TimelineRow, rowFirstSeq } from '../../lib/transcriptRows';
import { measureAnswerReveal } from '../../lib/answerReveal';
import { answerInputFocusedRef } from './shared';
import { createRowGeometry } from './rowGeometry';
import { useViewPositionStore } from '../../stores/viewPositionStore';
import { callUpOnChat, useVoiceStore } from '../../stores/voiceStore';

// The transcript is an INVERTED FlatList (spec/15 § Chat detail): data is newest-first, offset 0 is the
// newest message and stays so as the transcript grows, so a fresh mount starts at the newest with no scroll.

// Per-chat scroll memory (spec/15 § Chat detail), module-level so a position survives navigating away and
// back. `anchorSeq` restores by message identity; `offset` is the raw pixel fallback when nothing was anchored.
const chatScrollMemory = new Map<
  string,
  { offset: number; atBottom: boolean; anchorSeq: number | null }
>();
// Within this many px of offset 0 counts as at the newest message.
const AT_BOTTOM_SLOP = 24;
// Scrolled this far (px) from the newest message, a "go to beginning" button appears.
const SHOW_TO_BEGINNING_OFFSET = 3000;

// A freshly opened chat paints hidden until its content size has gone quiet for SETTLE_DEBOUNCE_MS: windowSize
// keeps mounting rows in the background after the position is right. SETTLE_MAX_MS is the ceiling, since a
// chat opened mid-stream never goes quiet. Opacity, not a conditional render, so onContentSizeChange keeps firing.
const SETTLE_DEBOUNCE_MS = 80;
const SETTLE_MAX_MS = 500;

/** Follow / restore / jump / settle logic for the transcript list, and the state of its scroll buttons. */
export function useTranscriptScroll({
  chatId,
  timeline,
  invertedRows,
  targetSeq,
  waiting,
  justCreated,
}: {
  chatId: string;
  timeline: ChatEventEntry[];
  invertedRows: TimelineRow[];
  targetSeq: number | null;
  /** The cards the chat waits on. */
  waiting: WaitingCards | null;
  justCreated: boolean;
}) {
  const waitingCardSeq = waiting?.seqs[0] ?? null;
  // Following the newest message shows a card at the end by itself.
  const waitingSeq = waiting?.last === true ? null : waitingCardSeq;
  // Opening a chat lands on the LATEST message, or restores where the user had scrolled to. `followRef` pins
  // to the newest message while the user is there and turns off the moment they drag away.
  const listRef = React.useRef<FlatList>(null);
  const followRef = React.useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = React.useState(false);
  // A call is on in this chat, from this phone or another surface: its live turns are the point of the view.
  const callOn = useVoiceStore((s) => callUpOnChat(s.calls, chatId));
  const [showToBeginning, setShowToBeginning] = React.useState(false);
  // True between a finger touching the list and the resulting momentum settling. Follow mode turns off only
  // inside it: a drag is an unambiguous signal of intent, where inferring it from position is not.
  const draggingRef = React.useRef(false);
  // Whether a user gesture is still in flight: open on touch and NOT closed by the finger lifting, because the
  // fling outlives the touch. Android reports onMomentumScrollEnd for a programmatic animation just as for a
  // fling, so this tells them apart. Anything we start ourselves closes it (see scrollToNewest).
  const gestureOpenRef = React.useRef(false);
  // The initial restore/pin runs once per open, on the first content
  // measurement (the timeline hydrates a frame or two after mount).
  const restoredRef = React.useRef(false);
  // Every optimistic-echo localId seen this open: a send is an echo APPEARING, so one not in here re-pins
  // (spec/15 § Chat detail). The whole set, not the newest: echoes reconcile away one at a time and an older
  // pending one must not read as a fresh send. `null` = not seeded; echoes present at open predate it.
  const seenLocalIdsRef = React.useRef<Set<string> | null>(null);
  const repinnedForSendRef = React.useRef(false);
  // Drives the list's opacity (see SETTLE_DEBOUNCE_MS); the refs let onContentSizeChange arm the debounce without depending on it.
  const [settled, setSettled] = React.useState(false);
  const settledRef = React.useRef(false);
  const settleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedAtRef = React.useRef(0);
  // Until when this open may still land on a waiting card; 0 once it has.
  const waitingUntilRef = React.useRef(0);
  // Jump-to (spec/03 § Chat search): the message this open should land on, until found or JUMP_WAIT_MS runs
  // out. Looked for on every content measurement, as the transcript hydrates over several frames. Never
  // writes chatScrollMemory: only the user's own scroll does. Once scrolled to, `key` is the row jumped to
  // until the list has laid it out: only then does it know where it is, so the jump is made once more.
  const jumpRef = React.useRef<{
    seq: number;
    deadline: number;
    highlight: boolean;
    key?: string;
  } | null>(null);
  const geometry = React.useMemo(createRowGeometry, []);
  // The list's data as of the last render, for `onContentSizeChange` to search
  // without taking the rows as a dependency.
  const invertedRowsRef = React.useRef(invertedRows);
  invertedRowsRef.current = invertedRows;
  // The message a remembered scroll position anchors to: the row nearest the middle of the viewable items.
  const anchorSeqRef = React.useRef<number | null>(null);
  // The list's own height as last laid out, and its offset as last reported by
  // ANY scroll (ours or the user's) — for `onLayout`'s hold-the-top-edge rule.
  const listHeightRef = React.useRef<number | null>(null);
  const offsetRef = React.useRef(0);
  // Where the oldest waiting card is from what is on screen, 'inView' while any is; null when none waits.
  const [waitingAt, setWaitingAt] = React.useState<'above' | 'inView' | 'below' | null>(null);
  // The rows on screen, by index: the list is inverted, so an older row has a higher one.
  const viewableRef = React.useRef({ newest: 0, oldest: 0 });
  const placeWaitingRef = React.useRef((): void => {});
  placeWaitingRef.current = () => {
    if (waiting === null) {
      setWaitingAt(null);
      return;
    }
    const { newest, oldest } = viewableRef.current;
    const at = waiting.seqs.map((seq) => rowIndexForSeq(invertedRowsRef.current, seq));
    if (at.some((i) => i >= newest && i <= oldest)) setWaitingAt('inView');
    else setWaitingAt(at[0]! !== -1 && at[0]! < newest ? 'below' : 'above');
  };
  React.useEffect(() => placeWaitingRef.current(), [waiting, invertedRows]);
  const onViewableItemsChanged = React.useRef(
    ({ viewableItems }: { viewableItems: Array<{ index?: number | null | undefined }> }): void => {
      if (viewableItems.length === 0) return;
      const shown = viewableItems.flatMap((v) => (typeof v.index === 'number' ? [v.index] : []));
      if (shown.length > 0) {
        viewableRef.current = { newest: Math.min(...shown), oldest: Math.max(...shown) };
        placeWaitingRef.current();
      }
      const mid = viewableItems[Math.floor((viewableItems.length - 1) / 2)];
      const index = mid?.index;
      if (index === null || index === undefined) return;
      const row = invertedRowsRef.current[index];
      if (!row) return;
      // A divider is not a message: keep the last real anchor.
      const seq = rowFirstSeq(row);
      if (seq !== null) anchorSeqRef.current = seq;
    },
  ).current;
  const viewabilityConfig = React.useRef({ itemVisiblePercentThreshold: 10 }).current;
  // The row jumped to, tinted for `JUMP_HIGHLIGHT_MS` so the eye finds it.
  const [highlightKey, setHighlightKey] = React.useState<string | null>(null);

  // Inverted: the newest message is offset 0, there is no scrollToEnd.
  const scrollToNewest = React.useCallback(
    (animated: boolean): void => {
      if (timeline.length === 0) return;
      // An animated scroll of ours supersedes any gesture still in flight, so the next momentum end is read as
      // our animation resting, not a user settle. (An instant scroll produces no momentum to disown.)
      if (animated) gestureOpenRef.current = false;
      listRef.current?.scrollToOffset({ offset: 0, animated });
    },
    [timeline.length],
  );

  // A chatId change is a fresh open: seed follow mode from the remembered
  // position (re-pin unless the user had scrolled up) and re-arm the restore.
  React.useEffect(() => {
    const saved = chatScrollMemory.get(chatId);
    followRef.current = saved ? saved.atBottom : true;
    setShowScrollToBottom(!followRef.current);
    restoredRef.current = false;
    // Before the send-re-pin effect on purpose: within the commit that changes chatId this runs first, so that
    // effect re-seeds against the chat now on screen.
    seenLocalIdsRef.current = null;
    repinnedForSendRef.current = false;
    // A stale anchor from the chat just left must never be written into this one's memory.
    anchorSeqRef.current = null;
    listHeightRef.current = null;
    offsetRef.current = 0;
    geometry.reset();
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    // `justCreated` skips the hide: this chat's only content is the message the send already put in the store,
    // so there is nothing to paint over.
    settledRef.current = justCreated;
    setSettled(justCreated);
    openedAtRef.current = Date.now();
    waitingUntilRef.current = openedAtRef.current + JUMP_WAIT_MS;
    // Also covers unmount, so a chat closed mid-settle never reveals into a torn-down screen.
    return () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    };
  }, [chatId, justCreated, geometry]);

  // Arm the jump for this open, after the chatId effect so the restore is re-armed; past the first measurement, look straight away.
  React.useEffect(() => {
    jumpRef.current =
      targetSeq === null
        ? null
        : { seq: targetSeq, deadline: Date.now() + JUMP_WAIT_MS, highlight: true };
    setHighlightKey(null);
    if (restoredRef.current) tryJumpRef.current();
  }, [chatId, targetSeq]);

  // A chat that would open at its newest message opens at the card it waits on, however it was opened.
  React.useEffect(() => {
    if (waitingSeq === null || targetSeq !== null || !followRef.current) return;
    if (Date.now() > waitingUntilRef.current) return;
    waitingUntilRef.current = 0;
    jumpRef.current = { seq: waitingSeq, deadline: Date.now() + JUMP_WAIT_MS, highlight: true };
    if (restoredRef.current) tryJumpRef.current();
  }, [chatId, waitingSeq, targetSeq]);

  React.useEffect(() => {
    if (highlightKey === null) return;
    const t = setTimeout(() => setHighlightKey(null), JUMP_HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [highlightKey]);

  // Sending re-pins to the bottom (spec/15 § Chat detail): a NEW localId anywhere in the timeline is a send.
  // Identity, not position: whatever the turn emits next (mode marker, permission card) lands after the echo.
  React.useEffect(() => {
    const seen = seenLocalIdsRef.current;
    const pending = new Set<string>();
    let newest: string | undefined;
    for (const e of timeline) {
      if (e.kind === 'message' && e.role === 'user' && e.localId !== undefined) {
        pending.add(e.localId);
        newest = e.localId;
      }
    }
    // Union, never a replacement: a localId that has reconciled away must not
    // be able to look new if an older pending echo puts it back in play.
    seenLocalIdsRef.current = seen === null ? pending : new Set([...seen, ...pending]);
    if (seen === null) return;
    if (newest === undefined || seen.has(newest)) return;
    // Dictation mode sends by itself while the user may be reading: leave the
    // scroll where it is (follow mode, if on, still carries the new turn).
    if (isDictatedSend(newest)) return;
    repinnedForSendRef.current = true;
    followRef.current = true;
    setShowScrollToBottom(false);
    scrollToNewest(false);
  }, [timeline, scrollToNewest]);

  // A call starting in this chat re-pins to the newest message like a send; follow mode then carries the live
  // turns. Keyed on `callOn` alone: scrollToNewest changes with every new row, and re-running then would
  // pull a user who has scrolled up back down.
  const scrollToNewestRef = React.useRef(scrollToNewest);
  scrollToNewestRef.current = scrollToNewest;
  React.useEffect(() => {
    if (!callOn) return;
    repinnedForSendRef.current = true;
    followRef.current = true;
    setShowScrollToBottom(false);
    scrollToNewestRef.current(false);
  }, [callOn]);

  // Re-arms on every content-size change this open has not yet settled from —
  // see `SETTLE_DEBOUNCE_MS` above.
  const armSettleTimer = React.useCallback((): void => {
    if (settledRef.current) return;
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    const elapsed = Date.now() - openedAtRef.current;
    const wait = Math.max(0, Math.min(SETTLE_DEBOUNCE_MS, SETTLE_MAX_MS - elapsed));
    settleTimerRef.current = setTimeout(() => {
      settledRef.current = true;
      setSettled(true);
    }, wait);
  }, []);

  // Scroll the list to the row holding `seq`; its key, or null when the list does not hold it (yet).
  const scrollToSeq = React.useCallback((seq: number): string | null => {
    const rows = invertedRowsRef.current;
    const index = rowIndexForSeq(rows, seq);
    if (index === -1) return null;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    return rows[index]!.key;
  }, []);

  // Scroll to the pending jump target if the list now holds it. True when it
  // jumped. The target sits mid-screen, following stops (the user is reading
  // history now, so the scroll-to-bottom button shows) and the row is tinted.
  const tryJump = React.useCallback((): boolean => {
    const jump = jumpRef.current;
    if (jump === null || jump.key !== undefined) return false;
    if (Date.now() > jump.deadline) {
      // Never arrived: give up and leave the chat where it normally opens.
      jumpRef.current = null;
      return false;
    }
    const key = scrollToSeq(jump.seq);
    if (key === null) return false;
    followRef.current = false;
    setShowScrollToBottom(true);
    if (jump.highlight) setHighlightKey(key);
    jumpRef.current = geometry.hasSeen(key) ? null : { ...jump, key };
    return true;
  }, [geometry, scrollToSeq]);
  const tryJumpRef = React.useRef(tryJump);
  tryJumpRef.current = tryJump;
  geometry.onSeen = (key) => {
    const jump = jumpRef.current;
    if (jump?.key !== key) return;
    jumpRef.current = null;
    scrollToSeq(jump.seq);
  };

  // A focused answer box in a tall question card can sit above the viewport: the list stands down from
  // re-pinning while it is focused, and an inverted list keeps the card's bottom in view as it grows.
  const revealAnswerInput = React.useCallback((): void => {
    if (!answerInputFocusedRef.current) return;
    const list = listRef.current?.getNativeScrollRef();
    if (!list) return;
    measureAnswerReveal(list, (delta) => {
      const offset = Math.max(0, offsetRef.current + delta);
      offsetRef.current = offset;
      listRef.current?.scrollToOffset({ offset, animated: false });
    });
  }, []);

  // Fires as content grows. The first fire for an open does the restore-or-pin (a no-op unless restoring a
  // scrolled-away offset, as offset 0 is already the newest); later fires re-assert offset 0 while following.
  const onContentSizeChange = React.useCallback((): void => {
    armSettleTimer();
    revealAnswerInput();
    if (!restoredRef.current) {
      restoredRef.current = true;
      // Opened at a search hit: that outranks both the remembered position and
      // the newest message. Not there yet → open normally, and keep looking.
      if (tryJump()) return;
      const saved = chatScrollMemory.get(chatId);
      // A send already made this open outranks the remembered position: otherwise the old offset is restored on
      // top of the send's re-pin and turns following off with it.
      if (saved && !saved.atBottom && !repinnedForSendRef.current) {
        // The user had scrolled up in this chat: honour that and stop
        // following, rather than yanking them back to the newest message.
        followRef.current = false;
        setShowScrollToBottom(true);
        // Prefer the anchor message over the raw offset; fall back to the offset when nothing was anchored or it is gone.
        if (
          saved.anchorSeq !== null &&
          rowIndexForSeq(invertedRowsRef.current, saved.anchorSeq) !== -1
        ) {
          jumpRef.current = {
            seq: saved.anchorSeq,
            deadline: Date.now() + JUMP_WAIT_MS,
            highlight: false,
          };
          tryJump();
        } else {
          listRef.current?.scrollToOffset({ offset: saved.offset, animated: false });
        }
      } else {
        scrollToNewest(false);
      }
      return;
    }
    if (tryJump()) return;
    // The finger owns the offset mid-drag: a pin now would undo each upward drag before it clears the slop.
    if (followRef.current && !draggingRef.current && !answerInputFocusedRef.current) {
      scrollToNewest(false);
    }
  }, [chatId, scrollToNewest, armSettleTimer, tryJump, revealAnswerInput]);

  const onScroll = React.useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const { contentOffset } = e.nativeEvent;
      offsetRef.current = contentOffset.y;
      // Offset alone decides "at newest": offset 0 is stable however much the transcript has grown.
      const atNewest = contentOffset.y <= AT_BOTTOM_SLOP;
      // Follow mode changes only on a drag; a programmatic re-pin must never turn it off. The button answers a
      // different question, "is the view off the newest message?", true however the list got there.
      setShowScrollToBottom(!atNewest);
      setShowToBeginning(contentOffset.y > SHOW_TO_BEGINNING_OFFSET);
      if (draggingRef.current) {
        followRef.current = atNewest;
        // Only remember a position the user actually chose.
        chatScrollMemory.set(chatId, {
          offset: contentOffset.y,
          atBottom: atNewest,
          anchorSeq: atNewest ? null : anchorSeqRef.current,
        });
        // Handover (spec/05): the same position, for the other surfaces.
        useViewPositionStore.getState().setScroll(chatId, atNewest ? null : anchorSeqRef.current);
      }
    },
    [chatId],
  );

  const onScrollBeginDrag = React.useCallback((): void => {
    jumpRef.current = null;
    draggingRef.current = true;
    gestureOpenRef.current = true;
  }, []);

  // Where the list came to rest under the user's own hand: recorded on drag end, and again where the fling it
  // threw stops. The later wins, so what is kept is where the list ended up.
  const recordUserSettle = React.useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const { contentOffset } = e.nativeEvent;
      const atNewest = contentOffset.y <= AT_BOTTOM_SLOP;
      followRef.current = atNewest;
      setShowScrollToBottom(!atNewest);
      chatScrollMemory.set(chatId, {
        offset: contentOffset.y,
        atBottom: atNewest,
        anchorSeq: atNewest ? null : anchorSeqRef.current,
      });
      // Handover (spec/05): where the list came to rest is what other surfaces
      // pick up — the drag-time reports above stop at the finger-lift.
      useViewPositionStore.getState().setScroll(chatId, atNewest ? null : anchorSeqRef.current);
    },
    [chatId],
  );

  const onScrollEndDrag = React.useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      draggingRef.current = false;
      recordUserSettle(e);
    },
    [recordUserSettle],
  );

  // A momentum end is the user's only if a finger set it off: Android reports one for a programmatic animation
  // too. Ownership (`gestureOpenRef`) is the test, not "is a drag in progress": a fling's own settle arrives
  // after the drag is over.
  const onMomentumScrollEnd = React.useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
      if (!gestureOpenRef.current) return;
      gestureOpenRef.current = false;
      recordUserSettle(e);
    },
    [recordUserSettle],
  );

  // When the keyboard opens, keep the newest message visible above it (spec/15 § Composer). A defensive
  // re-assert, as the window is adjustResize; a reader who is not following is left alone.
  React.useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      if (followRef.current && !answerInputFocusedRef.current) scrollToNewest(true);
    });
    return () => sub.remove();
  }, [scrollToNewest]);

  // A reader who is NOT following keeps what they were looking at when the list changes height (keyboard,
  // growing composer). An inverted list's offset is measured from the NEWEST end, so the view would slide up:
  // move the offset by the height lost or gained (spec/14 § Main chat panel).
  const onLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const height = e.nativeEvent.layout.height;
      const previous = listHeightRef.current;
      listHeightRef.current = height;
      if (previous === null || previous === height) return;
      // Following holds offset 0, which can leave a focused answer box above the shrunken viewport.
      if (followRef.current) {
        revealAnswerInput();
        return;
      }
      // Skipped mid-gesture (the finger owns the offset) and while settling (the open's own restore owns it,
      // and offsetRef may be stale).
      if (draggingRef.current || !settledRef.current) return;
      const offset = Math.max(0, offsetRef.current + (previous - height));
      offsetRef.current = offset;
      listRef.current?.scrollToOffset({ offset, animated: false });
    },
    [revealAnswerInput],
  );
  /** Land on a message by seq: the same path a search hit uses, tinted unless `highlight` is false. */
  const jumpToSeq = React.useCallback((seq: number, highlight = true): void => {
    jumpRef.current = { seq, deadline: Date.now() + JUMP_WAIT_MS, highlight };
    tryJumpRef.current();
  }, []);

  const goToNewest = React.useCallback((): void => {
    followRef.current = true;
    setShowScrollToBottom(false);
    scrollToNewest(true);
  }, [scrollToNewest]);

  const goToWaiting = React.useCallback((): void => {
    if (waitingSeq === null) goToNewest();
    else jumpToSeq(waitingSeq);
  }, [waitingSeq, goToNewest, jumpToSeq]);

  const goToBeginning = React.useCallback((): void => {
    followRef.current = false;
    listRef.current?.scrollToEnd({ animated: true });
  }, []);

  return {
    listRef,
    settled,
    highlightKey,
    // With the newest entry the card itself, and on screen, there is nowhere to go.
    showScrollToBottom: showScrollToBottom && waitingAt !== 'inView',
    waitingAt,
    showToBeginning,
    callOn,
    goToNewest,
    goToWaiting,
    goToBeginning,
    jumpToSeq,
    listProps: {
      onScroll,
      onLayout,
      onScrollBeginDrag,
      onScrollEndDrag,
      onMomentumScrollEnd,
      onContentSizeChange,
      getItemLayout: geometry.getItemLayout,
      CellRendererComponent: geometry.Cell,
      onViewableItemsChanged,
      viewabilityConfig,
    },
  };
}

export type TranscriptScroll = ReturnType<typeof useTranscriptScroll>;
