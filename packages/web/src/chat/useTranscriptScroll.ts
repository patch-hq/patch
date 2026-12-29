import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type TouchEvent,
  type UIEvent,
  type WheelEvent,
} from 'react';
import { loggedOf } from '@patch/wire/rows';
import { railMarkers, nextFarState, isFar, type FarState } from '../lib/scrollRail.js';
import { type ChatEventEntry, type WaitingCards, isDictatedSend } from '@patch/client';
import { useViewPositionStore, type ScrollAnchor } from '../stores/viewPositionStore.js';
import { callUpOnChat, useVoiceStore } from '../stores/voiceStore.js';

/** Every scroll timer and tolerance in one place. */
const SCROLL = {
  /** An open waits this long for a `?seq=` jump target to render before giving up. */
  jumpWaitMs: 5000,
  /** After landing, a jump keeps re-centring through the transcript's late layout. */
  jumpSettleMs: 1000,
  jumpHighlightMs: 2000,
  /** The same two for a restored position: wait for the anchor message, then keep it in place. */
  restoreWaitMs: 5000,
  restoreSettleMs: 1500,
  /** The scroll rail stays this long after the reader stops scrolling. */
  railIdleMs: 4000,
  /** Within this many px of the end counts as at the bottom. */
  atBottomPx: 50,
  /** A waiting card showing this much is on screen. */
  onScreenPx: 40,
  /** A scroll event within this of the value we set is our own echo. */
  echoTolerancePx: 2,
  /** A finger dragged this far down the screen is scrolling the transcript up. */
  touchUpSlopPx: 2,
  /** Opening a chat paints only the newest entries; older ones mount as the reader nears the top. */
  tailEntries: 60,
  tailChunk: 60,
  tailNearTopPx: 800,
} as const;

/** A pending or just-applied jump to one message of one chat. */
interface JumpTarget {
  chatId: string;
  seq: number;
  found: boolean;
  /** Until when layout changes re-centre the target (set once found). */
  settleUntil: number;
  /** When a target that never appeared is dropped. */
  expireAt: number;
}

/**
 * The open chat's transcript scroll: follow mode, the browser's echo of our own
 * pins, wheel/touch/key take-over, anchor capture and restore, `?seq=` jumps,
 * the scroll rail and the tail window. The position itself lives in
 * `viewPositionStore`. Effect order is load-bearing; see the notes on each.
 */
export function useTranscriptScroll({
  chatId,
  timeline,
  initialSeq,
  waiting,
  onSeqConsumed,
}: {
  chatId: string;
  timeline: readonly ChatEventEntry[];
  initialSeq: number | null;
  /** The cards the chat waits on. */
  waiting: WaitingCards | null;
  onSeqConsumed?: () => void;
}) {
  const waitingCardSeq = waiting?.seqs[0] ?? null;
  const waitingSeqs = waiting?.seqs.join() ?? '';
  // Following the newest message shows a card at the end by itself.
  const waitingSeq = waiting?.last === true ? null : waitingCardSeq;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  // Opening a chat lands on the newest message; a new message or reply scrolls into view.
  const streamRef = useRef<HTMLElement>(null);
  // Mirrors `followRef` for the floating down arrow (spec/14 § Main chat panel).
  const [showScrollDown, setShowScrollDown] = useState(false);
  // Where the oldest waiting card is from what is on screen, 'inView' while any is; null when none waits.
  const [waitingAt, setWaitingAt] = useState<'above' | 'inView' | 'below' | null>(null);
  // A call is on in this chat, from this surface or another (spec/14 § Main
  // chat panel — Scroll position): its live turns are the point of the view.
  const callOn = useVoiceStore((s) => callUpOnChat(s.calls, chatId));
  // The up arrow above it: jump straight to the first message of a long chat.
  const [showScrollUp, setShowScrollUp] = useState(false);
  const railPoints = useMemo(() => railMarkers(loggedOf(timeline)), [timeline]);
  const showScrollUpRef = useRef(false);
  showScrollUpRef.current = showScrollUp;
  // The scroll rail (up arrow + dated dots) is for someone heading a long way
  // up: it opens after a sustained upward burst, not whenever the chat is long,
  // and goes away again once the reader stops scrolling.
  const farRef = useRef<FarState>({ up: 0, lastAt: 0 });
  const railHideRef = useRef<number | null>(null);
  const railHoverRef = useRef(false);
  const armRailHide = (): void => {
    if (railHideRef.current !== null) window.clearTimeout(railHideRef.current);
    railHideRef.current = window.setTimeout(() => {
      railHideRef.current = null;
      if (railHoverRef.current) armRailHide();
      else setShowScrollUp(false);
    }, SCROLL.railIdleMs);
  };
  function noteFarScroll(el: HTMLElement, delta: number): void {
    farRef.current = nextFarState(farRef.current, delta, Date.now());
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - SCROLL.atBottomPx;
    if (atBottom) {
      setShowScrollUp(false);
      return;
    }
    if (timelineRef.current.length > SCROLL.tailEntries && isFar(farRef.current, el.clientHeight)) {
      setShowScrollUp(true);
    }
    if (showScrollUpRef.current || isFar(farRef.current, el.clientHeight)) armRailHide();
  }
  function railJump(seq: number | undefined, first: boolean): void {
    if (seq === undefined) return;
    jumpTo(first ? (timelineRef.current[0]?.seq ?? seq) : seq);
    armRailHide();
  }
  function jumpTo(seq: number): void {
    followRef.current = false;
    setShowScrollDown(true);
    restoreAnchorRef.current = null;
    jumpRef.current = {
      chatId,
      seq,
      found: false,
      settleUntil: 0,
      expireAt: Date.now() + SCROLL.jumpWaitMs,
    };
    tryJump();
  }
  function goToWaiting(): void {
    if (waitingSeq === null) followBottom();
    else jumpTo(waitingSeq);
  }
  useEffect(
    () => () => {
      if (railHideRef.current !== null) window.clearTimeout(railHideRef.current);
    },
    [],
  );
  const contentRef = useRef<HTMLDivElement>(null);
  // Index of the oldest mounted entry. `null` = the newest SCROLL.tailEntries, tracking
  // the tail as it grows. Keyed to the chat so a chat switch starts at the tail.
  const [windowState, setWindowState] = useState<{ chatId: string; from: number } | null>(null);
  const windowFrom =
    windowState !== null && windowState.chatId === chatId ? windowState.from : null;
  const windowStart = Math.min(
    windowFrom ?? Math.max(0, timeline.length - SCROLL.tailEntries),
    timeline.length,
  );
  const windowStartRef = useRef(windowStart);
  windowStartRef.current = windowStart;
  // Scroll position taken just before older entries mount, so the reader stays on
  // the same message once they are above it.
  const expandHoldRef = useRef<{ height: number; top: number } | null>(null);
  // Where the window began at the last layout, to tell the tail sliding forward from an open.
  const slidFromRef = useRef(windowStart);
  function expandTo(index: number, holdPosition: boolean): void {
    const el = streamRef.current;
    if (holdPosition && el) expandHoldRef.current = { height: el.scrollHeight, top: el.scrollTop };
    setWindowState({ chatId, from: Math.max(0, index) });
  }
  // A message that is not mounted (a jump target, a remembered anchor) is mounted on demand.
  function ensureSeqMounted(seq: number): void {
    const idx = timelineRef.current.findIndex((e) => e.seq === seq);
    if (idx >= 0 && idx < windowStartRef.current) expandTo(idx - 5, false);
  }
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    const hold = expandHoldRef.current;
    if (hold !== null) {
      expandHoldRef.current = null;
      setSelfScrollTop(el, hold.top + (el.scrollHeight - hold.height));
      return;
    }
    // The window slides with the tail; the browser compensates by moving scrollTop, which
    // the scroll handler would read as the user scrolling up. While following, land on the
    // bottom now so the event arrives as our own.
    const slid = windowStart > slidFromRef.current;
    slidFromRef.current = windowStart;
    if (slid && followRef.current) scrollToBottom();
    // Still shorter than two screens with older entries unmounted: no scroll to trigger more.
    if (windowStart > 0 && el.scrollHeight > 0 && el.scrollHeight < el.clientHeight * 2) {
      expandTo(windowStart - SCROLL.tailChunk, true);
    }
  }, [windowStart, timeline.length]);
  // Follow mode: keep the newest message pinned. The user scrolling up ends it; reaching the bottom resumes it.
  const followRef = useRef(true);
  // The scrollTop value WE last set, so the browser's (possibly late) echo of it is not read as the
  // user scrolling away. Value-based, not timer-based: we never animate, so any other value is the user's.
  const selfScrollTopRef = useRef<number | null>(null);
  // Last known scroll geometry from any source. A position test cannot tell a scroll up from content
  // growing under the user while streaming; a movement test can, since we only ever scroll down.
  const lastScrollRef = useRef({ top: 0, maxTop: 0 });
  // Where the current touch drag started, so a finger dragged DOWN the screen
  // (which scrolls the transcript UP) reads as scroll-up intent.
  const touchStartYRef = useRef<number | null>(null);
  // The initial restore/scroll-to-end runs once per open, on the first content
  // measurement — the timeline hydrates a frame or two after mount.
  const restoredRef = useRef(false);
  // Every optimistic-echo localId this open has seen: a send is an echo appearing that is not in here.
  // The whole set, because echoes lose their localId one at a time as the host's copies reconcile,
  // and a single remembered id would read an older pending echo as a fresh send. `null` until seeded:
  // echoes already present at open were sent before it and must not scroll.
  const seenLocalIdsRef = useRef<Set<string> | null>(null);
  // Whether a send has re-pinned since this chat was opened.
  const repinnedForSendRef = useRef(false);
  // Reply pin (see the effect below): how many user / assistant messages the
  // transcript held last time (null until seeded for this open), and whether
  // the user has scrolled UP since their latest message.
  const turnCountsRef = useRef<{ user: number; assistant: number } | null>(null);
  const scrolledUpSinceUserMsgRef = useRef(false);
  // The message a `?seq=` open is heading for. Held in a ref, not read from the
  // URL, because the param is cleared as soon as it is taken — so a later
  // re-render (or reopening the chat) never jumps again.
  const jumpRef = useRef<JumpTarget | null>(null);
  // Until when this open may still land on a waiting card; 0 once it has, or has landed elsewhere.
  const waitingUntilRef = useRef(0);
  // A restore that landed on an anchor message, re-applied by the ResizeObserver for
  // `restoreSettleMs` as late layout shifts height above it. Null once settled or overtaken by the user.
  const restoreAnchorRef = useRef<{
    chatId: string;
    anchor: ScrollAnchor;
    /** The anchor message has rendered and been put back in place. */
    found: boolean;
    settleUntil: number;
    /** When an anchor message that never rendered is given up on. */
    expireAt: number;
  } | null>(null);

  function setSelfScrollTop(el: HTMLElement, value: number): void {
    el.scrollTop = value;
    // Read back the (possibly clamped) applied value, not `value` itself.
    selfScrollTopRef.current = el.scrollTop;
    // Our own pin is the new "last known position": without this, a user wheel
    // that lands before the browser has dispatched the pin's own scroll event
    // would be measured against a position two pins old and read as downward.
    lastScrollRef.current = { top: el.scrollTop, maxTop: el.scrollHeight - el.clientHeight };
  }

  // The user asked to go up: stop following now, with no position test (mid-stream a small
  // scroll up still measures as at the bottom). Only when there is somewhere above to go.
  function cancelFollow(): void {
    const el = streamRef.current;
    if (!el || el.scrollTop <= 0) return;
    followRef.current = false;
    scrolledUpSinceUserMsgRef.current = true;
  }

  // Wheel/trackpad up.
  function onStreamWheel(e: WheelEvent<HTMLElement>): void {
    if (e.deltaY < 0) cancelFollow();
  }

  // A touch drag: the finger moving DOWN the screen scrolls the transcript UP.
  function onStreamTouchStart(e: TouchEvent<HTMLElement>): void {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  }

  function onStreamTouchMove(e: TouchEvent<HTMLElement>): void {
    const startY = touchStartYRef.current;
    const y = e.touches[0]?.clientY;
    if (startY === null || y === undefined) return;
    if (y > startY + SCROLL.touchUpSlopPx) cancelFollow();
  }

  function onStreamTouchEnd(): void {
    touchStartYRef.current = null;
  }

  // The keys that scroll a scrollport up. Shift+Space is Space's reverse.
  function onStreamKeyDown(e: KeyboardEvent<HTMLElement>): void {
    const k = e.key;
    if (k === 'ArrowUp' || k === 'PageUp' || k === 'Home' || (k === ' ' && e.shiftKey)) {
      cancelFollow();
    }
  }

  // The down arrow: back to following the newest message.
  function followBottom(): void {
    followRef.current = true;
    setShowScrollDown(false);
    scrollToBottom();
  }

  function scrollToBottom(): void {
    const el = streamRef.current;
    if (!el) return;
    setSelfScrollTop(el, el.scrollHeight);
  }

  // The message straddling the stream's top edge and how far scrolled past its top, or null when nothing renders.
  function captureScrollAnchor(el: HTMLElement): ScrollAnchor | null {
    const box = el.getBoundingClientRect();
    const msgs = el.querySelectorAll<HTMLElement>('[data-testid="msg"][data-seq]');
    for (const m of msgs) {
      const r = m.getBoundingClientRect();
      if (r.bottom <= box.top) continue;
      const seq = Number(m.dataset.seq);
      if (!Number.isFinite(seq)) return null;
      return { seq, delta: box.top - r.top };
    }
    return null;
  }

  // Put the anchor's message back at its captured offset. False when it is not rendered yet (it is mounted on demand).
  function applyScrollAnchor(el: HTMLElement, anchor: ScrollAnchor): boolean {
    const target = el.querySelector<HTMLElement>(
      `[data-testid="msg"][data-seq="${String(anchor.seq)}"]`,
    );
    if (target === null) {
      ensureSeqMounted(anchor.seq);
      return false;
    }
    const box = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const top = el.scrollTop + (t.top - box.top) + anchor.delta;
    setSelfScrollTop(el, Math.max(0, top));
    return true;
  }

  // Centre the jump target if it is on screen. The first landing ends follow mode (the user asked to read
  // HERE) and rings the message; positioned through setSelfScrollTop so it reads as ours.
  function tryJump(): boolean {
    const jump = jumpRef.current;
    const el = streamRef.current;
    if (jump === null || jump.chatId !== chatId || el === null) return false;
    if (!jump.found && Date.now() > jump.expireAt) {
      jumpRef.current = null;
      return false;
    }
    const target = el.querySelector<HTMLElement>(`[data-seq="${String(jump.seq)}"]`);
    if (target === null) {
      ensureSeqMounted(jump.seq);
      return false;
    }
    const box = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const offset = el.scrollTop + (t.top - box.top);
    // The decision dock covers the foot of the stream (its scroll-padding): centre in what is left.
    // A message taller than that can't be centred; show its start.
    const room = el.clientHeight - (parseFloat(getComputedStyle(el).scrollPaddingBottom) || 0);
    const top = t.height > room ? offset - 16 : offset - (room - t.height) / 2;
    followRef.current = false;
    scrolledUpSinceUserMsgRef.current = true;
    setSelfScrollTop(el, Math.max(0, top));
    if (!jump.found) {
      jump.found = true;
      jump.settleUntil = Date.now() + SCROLL.jumpSettleMs;
      target.classList.add('msg-jump-target');
      window.setTimeout(() => target.classList.remove('msg-jump-target'), SCROLL.jumpHighlightMs);
    }
    return true;
  }

  // Initial position for an open: restore the remembered anchor if the user had scrolled up in this chat,
  // otherwise pin to the newest message. Without an anchor the raw offset is used, with no settle correction.
  function applyInitialScroll(): void {
    const el = streamRef.current;
    if (!el) return;
    const saved = useViewPositionStore.getState().chats[chatId];
    if (saved && !saved.atBottom) {
      if (saved.anchor) {
        const found = applyScrollAnchor(el, saved.anchor);
        // Not rendered yet (applyScrollAnchor mounts it): keep the restore pending so
        // the ResizeObserver lands it once it appears. A raw offset here would be
        // clamped against the short tail and misread as the user scrolling.
        restoreAnchorRef.current = {
          chatId,
          anchor: saved.anchor,
          found,
          settleUntil: Date.now() + SCROLL.restoreSettleMs,
          expireAt: Date.now() + SCROLL.restoreWaitMs,
        };
      } else {
        setSelfScrollTop(el, saved.offset);
      }
    } else {
      scrollToBottom();
    }
  }

  // A fresh open: seed follow mode from the remembered position and re-arm the restore. The first
  // ResizeObserver fire is the authoritative pass; this one covers an already-cached timeline.
  useEffect(() => {
    const saved = useViewPositionStore.getState().chats[chatId];
    followRef.current = saved ? saved.atBottom : true;
    restoredRef.current = false;
    restoreAnchorRef.current = null;
    // Declared BEFORE the send-re-pin effect on purpose: within the commit that
    // changes chatId this runs first, so that effect re-seeds against the chat
    // now on screen rather than carrying the last one's echoes over.
    seenLocalIdsRef.current = null;
    repinnedForSendRef.current = false;
    turnCountsRef.current = null;
    // Reopened away from the bottom: the user's earlier scroll-up still stands.
    scrolledUpSinceUserMsgRef.current = saved ? !saved.atBottom : false;
    lastScrollRef.current = { top: 0, maxTop: 0 };
    touchStartYRef.current = null;
    waitingUntilRef.current = Date.now() + SCROLL.jumpWaitMs;
    applyInitialScroll();
  }, [chatId]);

  // Take the tab's jump target (a search result opens the chat AT that message). Declared AFTER the
  // open effect so the jump overrides the open's own restore-or-pin. The tab's copy is cleared at
  // once; the target lives on in `jumpRef` and is retried as the timeline hydrates and on every
  // layout change.
  useEffect(() => {
    if (initialSeq === null) {
      if (jumpRef.current !== null && jumpRef.current.chatId !== chatId) jumpRef.current = null;
      return;
    }
    onSeqConsumed?.();
    waitingUntilRef.current = 0;
    jumpRef.current = {
      chatId,
      seq: initialSeq,
      found: false,
      settleUntil: 0,
      expireAt: Date.now() + SCROLL.jumpWaitMs,
    };
    tryJump();
  }, [chatId, initialSeq, onSeqConsumed]);

  // A chat that would open at its newest message opens at the card it waits on, however it was opened.
  useEffect(() => {
    if (waitingSeq === null || !followRef.current || Date.now() > waitingUntilRef.current) return;
    waitingUntilRef.current = 0;
    jumpTo(waitingSeq);
  }, [chatId, waitingSeq]);

  useEffect(() => {
    if (waitingCardSeq === null) {
      setWaitingAt(null);
      return;
    }
    const el = streamRef.current;
    const drawn = (seq: number | string): Element | null =>
      el?.querySelector(`[data-seq="${String(seq)}"]`) ?? null;
    const oldest = drawn(waitingCardSeq);
    const places = new Map<Element, 'above' | 'inView' | 'below'>();
    // Older than the rows drawn (`windowStart`).
    if (!oldest) setWaitingAt('above');
    const watch = new IntersectionObserver(
      (seen) => {
        // The decision dock covers the foot of the stream.
        const dock = parseFloat(getComputedStyle(el!).getPropertyValue('--dock-h')) || 0;
        for (const { target, rootBounds, boundingClientRect } of seen) {
          const root = rootBounds!;
          const { top, bottom, height } = boundingClientRect;
          const shown = Math.min(bottom, root.bottom - dock) - Math.max(top, root.top);
          if (shown >= Math.min(height, SCROLL.onScreenPx)) places.set(target, 'inView');
          else places.set(target, top < root.top ? 'above' : 'below');
        }
        if ([...places.values()].includes('inView')) setWaitingAt('inView');
        else setWaitingAt((oldest && places.get(oldest)) ?? 'above');
      },
      { root: el, threshold: Array.from({ length: 21 }, (_, i) => i / 20) },
    );
    for (const seq of waitingSeqs.split(',')) {
      const card = drawn(seq);
      if (card) watch.observe(card);
    }
    return () => watch.disconnect();
  }, [chatId, waitingCardSeq, waitingSeqs, windowStart]);

  // The timeline hydrates over several frames after an open; retry a jump
  // whose message has not rendered yet each time it grows.
  useEffect(() => {
    const jump = jumpRef.current;
    if (jump === null || jump.found) return;
    tryJump();
  }, [timeline]);

  // While in follow mode, keep the latest message in view after every timeline
  // change (new turn, streaming token, tool block). rAF so the DOM has settled
  // its height for this paint before we measure scrollHeight.
  useEffect(() => {
    if (!followRef.current) return;
    requestAnimationFrame(() => {
      if (followRef.current) scrollToBottom();
    });
  }, [timeline]);

  // A call starting in this chat re-pins like a send, then follow mode carries the spoken turns.
  useEffect(() => {
    if (!callOn) return;
    followRef.current = true;
    jumpRef.current = null;
    restoreAnchorRef.current = null;
    setShowScrollDown(false);
    requestAnimationFrame(() => scrollToBottom());
  }, [callOn]);

  // Sending re-pins to the bottom even if the user had scrolled up. A send is a NEW localId anywhere in
  // the timeline, not only at the end: the turn's next entries land after the echo in the same commit.
  useEffect(() => {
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
    // A send outranks a landing jump or a settling restore: both return early from the
    // ResizeObserver, so a screenshot growing the transcript later would not be re-pinned.
    jumpRef.current = null;
    restoreAnchorRef.current = null;
    requestAnimationFrame(() => scrollToBottom());
  }, [timeline]);

  // A reply after the user's latest message pins unless they scrolled up since. Covers messages sent from
  // the phone or by voice, which carry no localId. Counts, not seqs: reconciling an echo changes the seq.
  useEffect(() => {
    let user = 0;
    let assistant = 0;
    for (const e of timeline) {
      if (e.kind !== 'message') continue;
      if (e.role === 'user') user++;
      else if (e.role === 'assistant') assistant++;
    }
    const prev = turnCountsRef.current;
    turnCountsRef.current = { user, assistant };
    if (prev === null) return;
    if (user > prev.user) scrolledUpSinceUserMsgRef.current = false;
    if (assistant <= prev.assistant || user === 0) return;
    if (scrolledUpSinceUserMsgRef.current) return;
    followRef.current = true;
    setShowScrollDown(false);
    requestAnimationFrame(() => scrollToBottom());
  }, [timeline]);

  // The timeline hydrates and grows long after the effects above ran: a ResizeObserver re-pins through
  // every height change while following. It also observes the stream itself, so the mobile keyboard
  // shrinking it re-pins the newest message; reading history leaves scrollTop alone.
  useEffect(() => {
    const content = contentRef.current;
    const stream = streamRef.current;
    if (!content || !stream) return;
    const ro = new ResizeObserver(() => {
      // A jump target outranks both the restore-or-pin and follow: while it is
      // still landing (or settling through late layout), re-centre on it. Not
      // found yet → fall through to the normal position until it appears.
      const jump = jumpRef.current;
      if (
        jump !== null &&
        jump.chatId === chatId &&
        (!jump.found || Date.now() < jump.settleUntil) &&
        tryJump()
      ) {
        restoredRef.current = true;
        return;
      }
      // First measurement after an open: the authoritative restore-or-pin. A send this open outranks the memory.
      if (!restoredRef.current) {
        restoredRef.current = true;
        if (repinnedForSendRef.current) scrollToBottom();
        else applyInitialScroll();
        return;
      }
      // A restore on an anchor re-pins to it for `restoreSettleMs`, as late layout moves it too.

      const restore = restoreAnchorRef.current;
      if (restore !== null && restore.chatId === chatId) {
        const el = streamRef.current;
        if (!restore.found && Date.now() < restore.expireAt) {
          if (el && applyScrollAnchor(el, restore.anchor)) {
            restore.found = true;
            restore.settleUntil = Date.now() + SCROLL.restoreSettleMs;
          }
          return;
        }
        if (restore.found && Date.now() < restore.settleUntil) {
          if (el) applyScrollAnchor(el, restore.anchor);
          return;
        }
        restoreAnchorRef.current = null;
      }
      if (followRef.current) scrollToBottom();
    });
    ro.observe(content);
    ro.observe(stream);
    return () => ro.disconnect();
  }, [chatId]);

  function onStreamScroll(e: UIEvent<HTMLElement>): void {
    const el = e.currentTarget;
    const maxTop = el.scrollHeight - el.clientHeight;
    const prev = lastScrollRef.current;
    lastScrollRef.current = { top: el.scrollTop, maxTop };
    if (el.scrollTop < SCROLL.tailNearTopPx && windowStartRef.current > 0) {
      expandTo(windowStartRef.current - SCROLL.tailChunk, true);
    }
    // Our own pin's echo is not a user scroll, or height growth during load would flip follow off mid-pin.
    if (
      selfScrollTopRef.current !== null &&
      Math.abs(el.scrollTop - selfScrollTopRef.current) < SCROLL.echoTolerancePx
    ) {
      selfScrollTopRef.current = null;
      return;
    }
    selfScrollTopRef.current = null;
    // The user has taken over: a jump still landing or settling must not pull
    // them back, and neither must a still-settling restore (above).
    jumpRef.current = null;
    restoreAnchorRef.current = null;
    noteFarScroll(el, el.scrollTop - prev.top);
    // A shrinking scroll range (a tool block collapsing, a placeholder being
    // replaced) drops scrollTop by exactly the amount the range lost, with no
    // input from anyone — subtract it before reading the rest as intent.
    const shrank = Math.max(0, prev.maxTop - maxTop);
    const movedUp = el.scrollTop < prev.top - shrank - 1;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - SCROLL.atBottomPx;
    // Moving up wins over the position test (mid-stream the bottom outruns a deliberate scroll). Already
    // following and not moving up: stay following, since late layout can overtake a pin before its event.
    if (movedUp) scrolledUpSinceUserMsgRef.current = true;
    followRef.current = movedUp ? false : followRef.current || atBottom;
    setShowScrollDown(!followRef.current);
    // Remember the position so reopening restores it, anchored to the top message rather than a pixel offset.
    const anchor = followRef.current ? null : captureScrollAnchor(el);
    useViewPositionStore
      .getState()
      .setScroll(chatId, { offset: el.scrollTop, atBottom: followRef.current, anchor });
  }

  return {
    streamRef,
    contentRef,
    windowStart,
    expandTo,
    // With the newest entry the card itself, and on screen, there is nowhere to go.
    showScrollDown: showScrollDown && waitingAt !== 'inView',
    waitingAt,
    showScrollUp,
    railPoints,
    callOn,
    railHoverRef,
    armRailHide,
    railJump,
    followBottom,
    goToWaiting,
    streamProps: {
      onScroll: onStreamScroll,
      onWheel: onStreamWheel,
      onTouchStart: onStreamTouchStart,
      onTouchMove: onStreamTouchMove,
      onTouchEnd: onStreamTouchEnd,
      onKeyDown: onStreamKeyDown,
    },
  };
}
