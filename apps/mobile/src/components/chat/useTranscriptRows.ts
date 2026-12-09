import React from 'react';
import type { ChatRow } from '../../stores/types';
import {
  type ChatEventEntry,
  type VoiceHandoffView,
  isLocalIdSettled,
  useChatStore,
} from '../../stores/chatStore';
import { NO_TIMELINE } from './shared';
import { branchPointsOf } from '../../lib/branchPoints';
import { deriveBadge } from '../../stores/types';
import { editQueuedMessage, takeSentEdit } from '../../lib/queuedActions';
import { queueRefusedCopy, errorCopy } from '@patch/wire';
import { getComposerDraft, setComposerDraft } from '../../lib/composerDraft';
import { rowsFromTimeline, type FlatTurnEnd, type Row } from '@patch/wire/rows';
import type { PlacedEntry, TimelineRow } from '../../lib/transcriptRows';
import { isQuestionRowCoveredByCard } from '../../lib/askUserQuestion';
import { useUiStore } from '../../stores/uiStore';

const EMPTY_HANDOFFS: Record<number, VoiceHandoffView> = {};

/**
 * The rows the list draws (spec/15 § Chat detail): tool calls folded into one row, an AskUserQuestion
 * already shown by its question card dropped. Queued turns (spec/04 ## Message queueing) are held apart
 * and drawn last, below the working indicator, so their position reads as not yet sent.
 */
export function useTranscriptRows(chatId: string, row: ChatRow | undefined) {
  const timeline = useChatStore((s) => s.timelines[chatId]) ?? NO_TIMELINE;
  const queuedEntries = React.useMemo(() => timeline.filter((e) => e.queued === true), [timeline]);
  const liveTimeline = React.useMemo(
    () => (queuedEntries.length === 0 ? timeline : timeline.filter((e) => e.queued !== true)),
    [timeline, queuedEntries],
  );
  const visibleTimeline = React.useMemo(
    () => liveTimeline.filter((e) => !isQuestionRowCoveredByCard(e, liveTimeline)),
    [liveTimeline],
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
  // Where each stopped / interrupted turn ended, by `turnId` (the server's cause). A status that states an
  // end the store has not seen (a reloaded chat) draws it at the end of the transcript.
  const turnEnds = useChatStore((s) => s.turnEnds[chatId]);
  const lastEnd = row?.chatStatus?.lastEnd;
  const endMarks = React.useMemo((): FlatTurnEnd[] => {
    const marks: FlatTurnEnd[] = [...(turnEnds ?? [])];
    if (lastEnd && !marks.some((m) => m.turnId === lastEnd.turnId)) {
      marks.push({
        turnId: lastEnd.turnId,
        cause: lastEnd.cause,
        ...(lastEnd.stoppedBy !== undefined ? { stoppedBy: lastEnd.stoppedBy } : {}),
        anchor: null,
      });
    }
    return marks;
  }, [turnEnds, lastEnd]);
  const snoozeRecords = row?.snoozeRecords;
  const chatModelForRows = row?.model;
  // spec/15 § Chat detail — hand-off rows: each hand-off's state, by its own message's seq.
  const voiceHandoffs = useChatStore((s) => s.voiceHandoffs[chatId] ?? EMPTY_HANDOFFS);
  // What was drawn last: a row that has not changed keeps its object, and a run that grew keeps its key.
  const drawnRef = React.useRef<{ chatId: string; rows: TimelineRow[] }>({ chatId, rows: [] });
  const rows = React.useMemo(() => {
    // spec/04 § Forking — edit and side thread only where the fork would succeed.
    const points = branchPointsOf(visibleTimeline, chatModelForRows);
    const previous = drawnRef.current.chatId === chatId ? drawnRef.current.rows : [];
    const built = rowsFromTimeline(visibleTimeline, previous as Row<PlacedEntry>[], {
      handoffs: voiceHandoffs,
      snoozeRecords,
      turnEnds: endMarks,
    }).map((r): TimelineRow => {
      if (r.kind !== 'entry') return r;
      const point = points.get(r.entry.seq);
      return point ? { ...r, branchPoint: point } : r;
    });
    drawnRef.current = { chatId, rows: built };
    return built;
  }, [chatId, visibleTimeline, snoozeRecords, chatModelForRows, voiceHandoffs, endMarks]);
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
    visibleTimeline,
    invertedRows,
    working,
    queuedEdit,
    onQueuedDraft,
    onEditQueued,
  };
}
