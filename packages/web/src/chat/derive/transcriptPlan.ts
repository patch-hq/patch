import {
  isInterruption,
  sendToCall,
  toolOwnsRow,
  turnEndLine,
  turnEndOffersContinue,
  type SnoozeRecord,
} from '@patch/wire';
import { isQuestionRowCoveredByCard } from '../../lib/askUserQuestion.js';
import {
  attemptPaging,
  liveAttemptSelection,
  type AttemptSelection,
} from '../../lib/turnAttempts.js';
import type { ChatEventEntry, TurnEndMark } from '../../stores/chatStore.js';
import { isRunning, type ChatRow } from '../../stores/types.js';
import { hostOfflineRun } from '../timeline/TimelineEntry.js';
import { isGroupableToolEntry } from '../timeline/tools/toolKinds.js';
import { pairedResult, resultIndexFor } from '../timeline/tools/toolResult.js';

/**
 * Everything the transcript needs to know about the timeline and chat row, read
 * once per render. Pure: nothing here changes what the store or cache holds.
 */
export interface TranscriptModel {
  timeline: ChatEventEntry[];
  /** Queued turns are held at the tail and render below the thinking indicator. */
  queuedFrom: number;
  showThinking: boolean;
  /** A job chat's first user turn is the trigger the job sent, not something typed. */
  firstUserSeq: number | undefined;
  /** While the limit card is up, the trailing error/interruption lines saying the same are not drawn. */
  limitTailStart: number;
  interruptedLineSeq: number | undefined;
  /** Stop markers by the timeline index they sit before. */
  stopMarkerAt: ReadonlyMap<number, TurnEndMark[]>;
  /** Only the newest end, and only while the chat is idle, can offer Continue. */
  continueTurnId: string | null;
  snoozeRecords: readonly SnoozeRecord[];
  /** The attempt each re-sent turn's pager is parked on, by the turn's seq. */
  attemptSel: ReadonlyMap<number, number>;
  paging: ReturnType<typeof attemptPaging>;
  promoteHoverPos: number | null;
}

export function deriveTranscript(
  timeline: ChatEventEntry[],
  row: ChatRow,
  turnEnds: readonly TurnEndMark[] | undefined,
  attemptSelRaw: ReadonlyMap<number, AttemptSelection>,
  promoteHover: string | null,
): TranscriptModel {
  let queuedFrom = timeline.length;
  while (queuedFrom > 0 && timeline[queuedFrom - 1]?.queued) queuedFrom--;
  const lastEntry = timeline[queuedFrom - 1];
  // Read from the entries above the queued block, so a queued turn cannot mask a streaming reply.
  const lastIsStreaming =
    lastEntry?.kind === 'message' && lastEntry.role === 'assistant' && lastEntry.streaming === true;
  // A running chat must never look dead: the indicator stays through mid-turn gaps and hides only while a reply streams.
  const showThinking = isRunning(row) && !lastIsStreaming;

  const firstUserSeq = row.jobId
    ? timeline.find((e) => e.kind === 'message' && e.role === 'user')?.seq
    : undefined;

  let limitTailStart = timeline.length;
  if (row.chatStatus?.limit) {
    while (limitTailStart > 0) {
      const t = timeline[limitTailStart - 1];
      if (
        !t ||
        !(t.kind === 'error' || (t.kind === 'message' && t.role === 'system' && t.synthetic))
      )
        break;
      limitTailStart--;
    }
  }

  // Continue sits on the newest interruption line, only while the server says Interrupted (spec/12).
  const interruptedLineSeq =
    row.chatStatus?.state === 'interrupted'
      ? [...timeline]
          .reverse()
          .find((e) => e.kind === 'message' && e.role === 'system' && isInterruption(e))?.seq
      : undefined;

  // A status stating an end the store has not seen (a reloaded chat) draws it at the transcript's end.
  const lastEnd = row.chatStatus?.lastEnd;
  const endMarks: TurnEndMark[] = [...(turnEnds ?? [])];
  if (
    lastEnd &&
    turnEndLine(lastEnd) !== null &&
    !endMarks.some((m) => m.turnId === lastEnd.turnId)
  ) {
    endMarks.push({
      turnId: lastEnd.turnId,
      cause: lastEnd.cause,
      ...(lastEnd.stoppedBy !== undefined ? { stoppedBy: lastEnd.stoppedBy } : {}),
      anchor: null,
    });
  }
  const stopMarkerAt = new Map<number, TurnEndMark[]>();
  for (const m of endMarks) {
    let at = queuedFrom;
    if (m.anchor) {
      const { seq, localId } = m.anchor;
      const k = timeline.findIndex(
        (e, idx) =>
          idx < queuedFrom && (localId !== undefined ? e.localId === localId : e.seq === seq),
      );
      if (k >= 0) at = k + 1;
    }
    stopMarkerAt.set(at, [...(stopMarkerAt.get(at) ?? []), m]);
  }
  const continueTurnId = lastEnd && !isRunning(row) ? lastEnd.turnId : null;

  // The queued message whose ↑ is hovered, as its 1-based place in the queued block.
  const promoteHoverIdx =
    promoteHover === null
      ? -1
      : timeline.findIndex((e, idx) => idx >= queuedFrom && e.localId === promoteHover);
  const promoteHoverPos = promoteHoverIdx < 0 ? null : promoteHoverIdx - queuedFrom + 1;

  // A page chosen before a newer attempt arrived is dropped, so the new run shows.
  const attemptSel = liveAttemptSelection(timeline, attemptSelRaw);
  return {
    timeline,
    queuedFrom,
    showThinking,
    firstUserSeq,
    limitTailStart,
    interruptedLineSeq,
    stopMarkerAt,
    continueTurnId,
    snoozeRecords: row.snoozeRecords ?? [],
    attemptSel,
    paging: attemptPaging(timeline, attemptSel),
    promoteHoverPos,
  };
}

export type PlanItem =
  | { kind: 'stopMarker'; mark: TurnEndMark; offersContinue: boolean }
  | { kind: 'snoozeDivider'; record: SnoozeRecord }
  | {
      kind: 'sentTo';
      key: string;
      index: number;
      head: { chatId: string; message: string };
      targets: SendTarget[];
      failed: boolean;
    }
  | { kind: 'tool'; index: number; entry: ChatEventEntry; result: ChatEventEntry; apps: boolean }
  | { kind: 'toolGroup'; index: number; entries: ChatEventEntry[] }
  | { kind: 'entry'; index: number; entry: ChatEventEntry; shown: ChatEventEntry };

interface SendTarget {
  chatId: string;
  failed: boolean;
}

/** Which snooze dividers and stop markers are already drawn, shared by the live and queued passes. */
export interface PlanState {
  dividersPlaced: Set<number>;
  stopMarkersPlaced: Set<number>;
}
export const newPlanState = (): PlanState => ({
  dividersPlaced: new Set(),
  stopMarkersPlaced: new Set(),
});

function stopMarkersBefore(m: TranscriptModel, st: PlanState, idx: number): PlanItem[] {
  const out: PlanItem[] = [];
  m.stopMarkerAt.forEach((marks, at) => {
    if (at > idx || st.stopMarkersPlaced.has(at)) return;
    st.stopMarkersPlaced.add(at);
    for (const mark of marks) {
      out.push({
        kind: 'stopMarker',
        mark,
        offersContinue: m.continueTurnId === mark.turnId && turnEndOffersContinue(mark),
      });
    }
  });
  return out;
}

// A divider sits before the first entry after the log position its snooze started at.
function dividersBefore(m: TranscriptModel, st: PlanState, seq: number | null): PlanItem[] {
  const out: PlanItem[] = [];
  m.snoozeRecords.forEach((record, idx) => {
    if (st.dividersPlaced.has(idx) || (seq !== null && seq <= record.startSeq)) return;
    st.dividersPlaced.add(idx);
    out.push({ kind: 'snoozeDivider', record });
  });
  return out;
}

/** The rows for timeline[from, to): what to draw, in order, with pairing, merging and collapsing resolved. */
export function planRows(
  m: TranscriptModel,
  st: PlanState,
  from: number,
  to: number,
  handoffAnswerSeqs: ReadonlySet<number>,
): PlanItem[] {
  const { timeline, paging } = m;
  const out: PlanItem[] = [];
  // Each `view_file` call paired with its own result; a batch puts them several
  // entries apart, so neither side can be decided from its neighbours alone.
  const viewFileResult = new Map<number, ChatEventEntry>();
  const usedByViewFile = new Set<number>();
  for (let k = from; k < to; k++) {
    const call = timeline[k];
    if (
      !call ||
      paging.hidden.has(k) ||
      call.kind !== 'tool_call' ||
      !toolOwnsRow(call.tool, call.toolArgs)
    )
      continue;
    const j = resultIndexFor(timeline, call, k, to);
    const found = j === -1 ? undefined : timeline[j];
    if (!found) continue;
    viewFileResult.set(k, found);
    usedByViewFile.add(j);
  }
  // The same message sent to several chats is one card naming them all. Only
  // sends separated by nothing but other sends' calls and results merge.
  const mergedSends = new Set<number>();
  const sendGroups = new Map<number, SendTarget[]>();
  for (let k = from; k < to; k++) {
    const first = timeline[k];
    if (!first || mergedSends.has(k) || paging.hidden.has(k) || !viewFileResult.has(k)) continue;
    const head = first.kind === 'tool_call' ? sendToCall(first.tool, first.toolArgs) : null;
    if (!head) continue;
    const others: SendTarget[] = [];
    for (let j = k + 1; j < to; j++) {
      const e = timeline[j];
      if (!e || paging.hidden.has(j)) break;
      if (e.kind === 'tool_result') continue;
      const t = e.kind === 'tool_call' ? sendToCall(e.tool, e.toolArgs) : null;
      if (!t || t.message !== head.message || !viewFileResult.has(j)) break;
      if (t.chatId !== head.chatId && !others.some((o) => o.chatId === t.chatId)) {
        others.push({ chatId: t.chatId, failed: viewFileResult.get(j)?.toolIsError === true });
      }
      mergedSends.add(j);
    }
    if (others.length > 0) sendGroups.set(k, others);
  }

  let i = from;
  while (i < to) {
    const entry = timeline[i];
    if (!entry) break;
    out.push(...stopMarkersBefore(m, st, i), ...dividersBefore(m, st, entry.seq));
    if (i >= m.limitTailStart || paging.hidden.has(i)) {
      i++;
      continue;
    }
    // Queued turns hitting the same failure each raise an error; a repeat straight after itself is drawn once.
    if (entry.kind === 'error' && i > from) {
      const prev = timeline[i - 1];
      if (
        prev?.kind === 'error' &&
        prev.content === entry.content &&
        prev.errorCode === entry.errorCode
      ) {
        i++;
        continue;
      }
    }
    // Back-to-back "was offline" lines for one host are one outage: only the last is drawn, spanning the run.
    let shown = entry;
    if (entry.kind === 'message' && entry.role === 'system') {
      const run = hostOfflineRun(timeline, i);
      if (run) {
        if (!run.isLast) {
          i++;
          continue;
        }
        const { hostOffline: _typed, ...rest } = entry;
        shown = { ...rest, content: `${run.hostName} was offline ${run.span}` };
      }
    }
    if (
      (entry.kind === 'message' &&
        entry.role === 'assistant' &&
        handoffAnswerSeqs.has(entry.seq)) ||
      usedByViewFile.has(i) ||
      mergedSends.has(i) ||
      isQuestionRowCoveredByCard(entry, timeline)
    ) {
      i++;
      continue;
    }
    // A `view_file` takes its own row so the file is on screen next to other calls or not.
    const ownResult = viewFileResult.get(i);
    if (ownResult) {
      const targets = sendGroups.get(i);
      const head = targets ? sendToCall(entry.tool, entry.toolArgs) : null;
      if (targets && head) {
        out.push({
          kind: 'sentTo',
          key: entry.callId ?? String(entry.seq),
          index: i,
          head,
          targets,
          failed: ownResult.toolIsError === true,
        });
      } else {
        out.push({ kind: 'tool', index: i, entry, result: ownResult, apps: false });
      }
      i++;
      continue;
    }
    if (isGroupableToolEntry(entry)) {
      let end = i;
      let calls = 0;
      for (let j = i; j < to; j++) {
        const next = timeline[j];
        if (!next || !isGroupableToolEntry(next) || usedByViewFile.has(j) || paging.hidden.has(j))
          break;
        if (next.kind === 'tool_call') calls++;
        end = j + 1;
      }
      if (calls > 1) {
        out.push({ kind: 'toolGroup', index: i, entries: timeline.slice(i, end) });
        i = end;
        continue;
      }
      // One call and its result are one thing that happened: folded into one row.
      const paired = pairedResult(timeline, i, to);
      if (paired) {
        out.push({ kind: 'tool', index: i, entry, result: paired, apps: true });
        i += 2;
        continue;
      }
    }
    out.push({ kind: 'entry', index: i, entry, shown });
    i++;
  }
  out.push(...stopMarkersBefore(m, st, to));
  // Snoozes that began after everything drawn so far close the transcript.
  if (to === timeline.length) out.push(...dividersBefore(m, st, null));
  return out;
}
