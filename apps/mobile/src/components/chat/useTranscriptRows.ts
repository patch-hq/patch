import React from 'react';
import { loggedOf } from '@patch/wire/rows';
import type { ChatRow } from '../../stores/types';
import { type ChatEventEntry, isLocalIdSettled, useChatStore } from '../../stores/chatStore';
import { NO_TIMELINE } from './shared';
import { branchPointsOf, buildTrackNav, placeTrackNav, deriveBadge } from '@patch/wire';
import { editQueuedMessage, takeSentEdit } from '../../lib/queuedActions';
import { queueRefusedCopy, errorCopy } from '@patch/wire';
import { getComposerDraft, setComposerDraft } from '../../lib/composerDraft';
import {
  attemptPager,
  limitTailKeys,
  liveAttemptSelection,
  pageAttempts,
  rowsOf,
  rowsStateOf,
  type AttemptSelection,
} from '@patch/wire/rows';
import type { TimelineRow } from '../../lib/transcriptRows';
import { useUiStore } from '../../stores/uiStore';

/**
 * The rows the list draws (spec/15 § Chat detail): tool calls folded into one row, an AskUserQuestion
 * already shown by its question card dropped. Queued turns (spec/04 ## Message queueing) are held apart
 * and drawn last, below the working indicator, so their position reads as not yet sent.
 */
export function useTranscriptRows(chatId: string, row: ChatRow | undefined) {
  const timeline = useChatStore((s) => s.timelines[chatId]) ?? NO_TIMELINE;
  const lastEnd = row?.chatStatus?.lastEnd;
  // Every row the log and the sends waiting on it make; queued turns are drawn apart, below the indicator.
  const built = React.useMemo(() => rowsOf(rowsStateOf(timeline), lastEnd), [timeline, lastEnd]);
  // The attempt each re-sent turn's pager is parked on, by the turn's seq; absent means the newest.
  const [attemptSelRaw, setAttemptSel] = React.useState<ReadonlyMap<number, AttemptSelection>>(
    new Map(),
  );
  const onAttemptAt = React.useCallback((seq: number, idx: number, lastSeq: number): void => {
    setAttemptSel((m) => new Map(m).set(seq, { idx, lastSeq }));
  }, []);
  // A page chosen before a newer attempt arrived is dropped, so the new run shows.
  const attemptSel = React.useMemo(
    () => liveAttemptSelection(loggedOf(timeline), attemptSelRaw),
    [timeline, attemptSelRaw],
  );
  const paged = React.useMemo(() => pageAttempts(built, attemptSel), [built, attemptSel]);
  const queuedEntries = React.useMemo(() => timeline.filter((e) => e.queued === true), [timeline]);
  const liveTimeline = React.useMemo(
    () => (queuedEntries.length === 0 ? timeline : timeline.filter((e) => e.queued !== true)),
    [timeline, queuedEntries],
  );
  // The queued message whose editor is open and what is typed in it. Held here, not in the row, so an
  // edit that loses the race with the message starting can still be handed to the composer (§ Edit).
  const [queuedEdit, setQueuedEdit] = React.useState<{ localId: string; text: string } | null>(
    null,
  );
  React.useEffect(() => setQueuedEdit(null), [chatId]);
  React.useEffect(() => {
    if (!queuedEdit) return;
    const still = timeline.find((e) => e.kind === 'message' && e.localId === queuedEdit.localId);
    if (still?.queued) return;
    useUiStore
      .getState()
      .pushError(
        still || isLocalIdSettled(chatId, queuedEdit.localId)
          ? errorCopy.title('messageSent')
          : errorCopy.title('messageGone'),
        { detail: 'Your edit is in the composer' },
      );
    const held = getComposerDraft(chatId);
    setComposerDraft(chatId, held.length > 0 ? `${held}\n${queuedEdit.text}` : queuedEdit.text);
    setQueuedEdit(null);
  }, [timeline, queuedEdit, chatId]);
  const onQueuedDraft = React.useCallback((localId: string, text: string | null): void => {
    setQueuedEdit(text === null ? null : { localId, text });
  }, []);
  const onEditQueued = React.useCallback(
    (entry: ChatEventEntry, text: string): void => {
      setQueuedEdit(null);
      editQueuedMessage(chatId, entry, text);
    },
    [chatId],
  );
  // The server refused a queue control: say why. The message was never removed locally, so it stays;
  // an edit that was refused goes back to the composer.
  const queueRefusal = useChatStore((s) => s.queueRefusal);
  const seenRefusal = React.useRef(queueRefusal?.nonce ?? 0);
  React.useEffect(() => {
    if (!queueRefusal || queueRefusal.nonce === seenRefusal.current) return;
    seenRefusal.current = queueRefusal.nonce;
    if (queueRefusal.chatId !== chatId) return;
    const refused = queueRefusedCopy(queueRefusal.action, queueRefusal.reason);
    useUiStore.getState().pushError(refused.title, { detail: refused.detail });
    if (queueRefusal.action !== 'edit') return;
    const text = takeSentEdit(queueRefusal.localId);
    if (text === undefined) return;
    const held = getComposerDraft(chatId);
    setComposerDraft(chatId, held.length > 0 ? `${held}\n${text}` : text);
  }, [queueRefusal, chatId]);
  const graph = useChatStore((s) => s.branchGraphs[chatId]);
  // The switcher of each fork point, on the turn that carries it in the track shown.
  const trackNav = React.useMemo(
    () =>
      graph
        ? placeTrackNav(
            buildTrackNav(graph.branches, graph.activeBranchId),
            graph.branches,
            graph.activeBranchId,
            loggedOf(timeline),
          )
        : null,
    [graph, timeline],
  );
  const chatModelForRows = row?.model;
  const hasLimit = row?.chatStatus?.limit !== undefined;
  const rows = React.useMemo((): TimelineRow[] => {
    // spec/04 § Forking — edit and side thread only where the fork would succeed.
    const points = branchPointsOf(loggedOf(liveTimeline), chatModelForRows);
    const live = paged.filter((r) => !(r.kind === 'entry' && r.entry.queued === true));
    // The limit card says what the trailing error lines say.
    const limitTail = hasLimit ? limitTailKeys(live) : null;
    return live
      .filter((r) => limitTail === null || !limitTail.has(r.key))
      .map((r) => {
        if (r.kind !== 'entry' || r.entry.seq === undefined) return r;
        const { seq } = r.entry;
        const point = points.get(seq);
        const pager = attemptPager(r.entry, attemptSel.get(seq));
        const tracks = trackNav?.get(seq);
        return point || pager || tracks
          ? {
              ...r,
              ...(point ? { branchPoint: point } : {}),
              ...(pager ? { pager } : {}),
              ...(tracks ? { tracks } : {}),
            }
          : r;
      }) as TimelineRow[];
  }, [paged, attemptSel, trackNav, liveTimeline, chatModelForRows, hasLimit]);
  // FlatList `inverted` wants newest-first; `rows` stays chronological for everything else.
  const invertedRows = React.useMemo(() => [...rows].reverse(), [rows]);
  // The agent is composing a reply: show the typing indicator until the turn produces its first
  // assistant-side event after the user's last message (the row's `activity` can lag behind it).
  // Over the live transcript only: a queued turn has not started.
  const assistantResponded = React.useMemo(() => {
    const lastUserIdx = liveTimeline.reduce(
      (idx, e, i) => (e.kind === 'message' && e.role === 'user' ? i : idx),
      -1,
    );
    return liveTimeline.some(
      (e, i) =>
        i > lastUserIdx &&
        (e.kind === 'tool_call' ||
          e.kind === 'tool_result' ||
          (e.kind === 'message' && e.role === 'assistant')),
    );
  }, [liveTimeline]);
  const working = row ? deriveBadge(row) === 'working' && !assistantResponded : false;
  return {
    timeline,
    queuedEntries,
    invertedRows,
    working,
    queuedEdit,
    onQueuedDraft,
    onEditQueued,
    onAttemptAt,
  };
}
