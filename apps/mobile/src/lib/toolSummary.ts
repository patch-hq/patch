// spec/15 ## Chat detail — mobile's tool rows follow web's rules (spec/14 ##
// Main chat panel): a consecutive run of more than one call folded into a
// single row. The run detection is a pure function here because the mobile
// transcript is a FlatList and needs its rows as data.

import {
  isGroupableToolCall,
  sendToCall,
  toolOwnsRow,
  turnEndLine,
  type SnoozeRecord,
  type StoppedBy,
  type TurnEndCause,
} from '@patch/wire';

import type { ChatEventEntry, VoiceHandoffView } from '../stores/chatStore';

/** A transcript row: either one timeline entry, or a folded run of tool entries. */
export type TimelineRow =
  | {
      kind: 'entry';
      key: string;
      entry: ChatEventEntry;
      result?: ChatEventEntry;
      /** Where the voice hand-off this entry is stands (spec/15 § Chat detail — hand-off rows). */
      handoff?: VoiceHandoffView;
      /** spec/04 § Forking — whether an edit or a side thread here would fork. */
      branchPoint?: { edit: boolean; side: boolean };
      /** The same message also went to these chats: one "Sent to" card names them all. */
      sendTargets?: { chatId: string; failed: boolean }[];
    }
  | { kind: 'group'; key: string; entries: ChatEventEntry[] }
  /** Where a snooze began (spec/04 § Snooze → Back): a permanent divider, not a message. */
  | { kind: 'snooze'; key: string; record: SnoozeRecord }
  /** Where a turn ended by a person's act (spec/15 § Chat detail): "Stopped" — drawn from the server's cause. */
  | {
      kind: 'turnEnd';
      key: string;
      text: string;
      turnId: string;
      cause: TurnEndCause;
      stoppedBy?: StoppedBy;
    };

/** The first message seq a row stands for, or `null` for a row that is not a message. */
export function rowFirstSeq(row: TimelineRow): number | null {
  if (row.kind === 'snooze' || row.kind === 'turnEnd') return null;
  return row.kind === 'group' ? (row.entries[0]?.seq ?? null) : row.entry.seq;
}

/**
 * Put each snooze's divider before the first row that comes after the log
 * position the snooze began at; one that began after everything drawn closes
 * the transcript. Chronological in, chronological out.
 */
export function insertSnoozeDividers(
  rows: TimelineRow[],
  records: readonly SnoozeRecord[] | undefined,
): TimelineRow[] {
  if (!records || records.length === 0) return rows;
  const out: TimelineRow[] = [];
  const placed = new Set<number>();
  const place = (seq: number | null): void => {
    records.forEach((record, i) => {
      if (placed.has(i) || (seq !== null && seq <= record.startSeq)) return;
      placed.add(i);
      out.push({ kind: 'snooze', key: `snooze-${record.startedAt}`, record });
    });
  };
  for (const row of rows) {
    place(rowFirstSeq(row));
    out.push(row);
  }
  place(null);
  return out;
}

/**
 * Can this entry be folded into a run? A file-edit call renders its own inline
 * diff, a `Monitor` call names the watcher it armed and a `view_file` is the
 * file itself, so each keeps its own row (`@patch/wire`'s `isGroupableToolCall`).
 */
function isGroupable(entry: ChatEventEntry): boolean {
  if (entry.kind === 'tool_result') return true;
  if (entry.kind !== 'tool_call') return false;
  // Shared with web and with the host that summarises each run.
  return isGroupableToolCall(entry.tool, entry.toolArgs);
}

/**
 * This call's own result, if it is the very next entry and shares its
 * `callId` — what a lone call's result looks like. A BATCH does not: the
 * agent emits every call and then every result, so a run of more than one
 * call folds into a `group` row above instead (mirrors web's `pairedResult`,
 * `packages/web/src/routes/ChatRoute.tsx`).
 */
export function pairedResult(timeline: ChatEventEntry[], i: number): ChatEventEntry | undefined {
  const call = timeline[i];
  const next = timeline[i + 1];
  if (!call || !next || next.kind !== 'tool_result') return undefined;
  if (!call.callId || call.callId !== next.callId) return undefined;
  return next;
}

/**
 * Fold each maximal consecutive run of groupable tool entries making MORE than
 * one call into a single row. Keys carry the entry's real index so they stay
 * unique when two entries share a seq (an optimistic entry and its echo). A
 * run of exactly one call folds its own result into the same row instead (the user,
 * via screenshot: a lone call still rendered as two rows — "tool call appears
 * twice", the bug web already fixed) rather than leaving that result to be
 * emitted as its own row on the next iteration.
 */
export function groupToolRuns(timeline: ChatEventEntry[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  // Each `view_file` call paired with its OWN result (matched by `callId`, not
  // by adjacency: a batch puts the call and its result several entries apart),
  // and the indices of the results those pairs use up. Its row IS the file, so
  // it has to take its result; and that result must not be drawn again.
  const viewFileResult = new Map<number, ChatEventEntry>();
  const usedByViewFile = new Set<number>();
  for (let k = 0; k < timeline.length; k++) {
    const call = timeline[k];
    if (
      !call ||
      call.kind !== 'tool_call' ||
      !toolOwnsRow(call.tool, call.toolArgs) ||
      !call.callId
    )
      continue;
    const j = timeline.findIndex(
      (e, at) => at > k && e.kind === 'tool_result' && e.callId === call.callId,
    );
    const found = j === -1 ? undefined : timeline[j];
    if (!found) continue;
    viewFileResult.set(k, found);
    usedByViewFile.add(j);
  }
  // The same message sent to several chats is one card naming them all. Only
  // sends separated by nothing but other sends' calls and results merge (a
  // parallel batch); the followers' calls are skipped, their results are
  // already in `usedByViewFile`.
  const mergedSends = new Set<number>();
  const sendTargets = new Map<number, { chatId: string; failed: boolean }[]>();
  for (let k = 0; k < timeline.length; k++) {
    const first = timeline[k];
    if (!first || mergedSends.has(k) || !viewFileResult.has(k)) continue;
    const head = first.kind === 'tool_call' ? sendToCall(first.tool, first.toolArgs) : null;
    if (!head) continue;
    const others: { chatId: string; failed: boolean }[] = [];
    for (let j = k + 1; j < timeline.length; j++) {
      const e = timeline[j];
      if (!e) break;
      if (e.kind === 'tool_result') continue;
      const t = e.kind === 'tool_call' ? sendToCall(e.tool, e.toolArgs) : null;
      if (!t || t.message !== head.message || !viewFileResult.has(j)) break;
      if (t.chatId !== head.chatId && !others.some((o) => o.chatId === t.chatId)) {
        others.push({ chatId: t.chatId, failed: viewFileResult.get(j)?.toolIsError === true });
      }
      mergedSends.add(j);
    }
    if (others.length > 0) sendTargets.set(k, others);
  }
  let i = 0;
  while (i < timeline.length) {
    const entry = timeline[i];
    if (!entry) break;
    if (usedByViewFile.has(i) || mergedSends.has(i)) {
      i++;
      continue;
    }
    if (isGroupable(entry)) {
      let end = i;
      let calls = 0;
      for (let j = i; j < timeline.length; j++) {
        const next = timeline[j];
        if (!next || !isGroupable(next)) break;
        if (next.kind === 'tool_call') calls++;
        end = j + 1;
      }
      if (calls > 1) {
        rows.push({
          kind: 'group',
          key: `g-${entry.seq}-${i}`,
          entries: timeline.slice(i, end).filter((_, o) => !usedByViewFile.has(i + o)),
        });
        i = end;
        continue;
      }
      if (entry.kind === 'tool_call') {
        const result = pairedResult(timeline, i);
        if (result) {
          rows.push({ kind: 'entry', key: `${entry.seq}-${i}`, entry, result });
          i += 2;
          continue;
        }
      }
    }
    const fileResult = viewFileResult.get(i);
    if (fileResult) {
      const targets = sendTargets.get(i);
      rows.push({
        kind: 'entry',
        key: `${entry.seq}-${i}`,
        entry,
        result: fileResult,
        ...(targets ? { sendTargets: targets } : {}),
      });
      i++;
      continue;
    }
    rows.push({
      kind: 'entry',
      key: `${entry.seq}-${i}`,
      entry,
    });
    i++;
  }
  return rows;
}

/**
 * Put each stopped or interrupted turn's line after the row holding the entry the turn ended on (by
 * the server's `turnId`, noted when it said so); one with no place in the list closes the transcript.
 * A turn whose cause has no line of its own (completed, failed, cut off) adds nothing.
 */
export function insertTurnEnds(
  rows: TimelineRow[],
  marks: ReadonlyArray<{
    turnId: string;
    cause: TurnEndCause;
    stoppedBy?: StoppedBy;
    anchor: { seq: number; localId?: string } | null;
  }>,
): TimelineRow[] {
  if (marks.length === 0) return rows;
  const holds = (r: TimelineRow, a: { seq: number; localId?: string }): boolean => {
    if (r.kind === 'snooze' || r.kind === 'turnEnd') return false;
    const entries = r.kind === 'group' ? r.entries : [r.entry];
    return entries.some((e) =>
      a.localId !== undefined ? e.localId === a.localId : e.seq === a.seq,
    );
  };
  const after = new Map<number, TimelineRow[]>();
  const tail: TimelineRow[] = [];
  for (const m of marks) {
    const text = turnEndLine(m);
    if (text === null) continue;
    const row: TimelineRow = {
      kind: 'turnEnd',
      key: `turn-end-${m.turnId}`,
      text,
      turnId: m.turnId,
      cause: m.cause,
      ...(m.stoppedBy !== undefined ? { stoppedBy: m.stoppedBy } : {}),
    };
    const at = m.anchor ? rows.findIndex((r) => holds(r, m.anchor!)) : -1;
    if (at < 0) tail.push(row);
    else after.set(at, [...(after.get(at) ?? []), row]);
  }
  const out: TimelineRow[] = [];
  rows.forEach((r, i) => {
    out.push(r, ...(after.get(i) ?? []));
  });
  return [...out, ...tail];
}
