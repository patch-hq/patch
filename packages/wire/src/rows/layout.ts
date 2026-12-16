import { sendToCall } from '../chat-send.js';
import { isGroupableToolCall, toolOwnsRow } from '../tool-runs.js';
import type { Entry } from './entry.js';
import { inboundOf } from './inbound.js';
import { isQuietLine } from './lineOf.js';
import type { EntryRow, LinesRow, Row, RowKey, ToolCall, VoiceHandoffView } from './types.js';

/** What a row's layout reads besides the entries themselves. */
export interface LayoutEnv<E extends Entry = Entry> {
  results: ReadonlyMap<string, E>;
  handoffs: ReadonlyMap<number, VoiceHandoffView>;
  /** Seqs of the agent's messages drawn inside a hand-off's row, not again below. */
  answers: ReadonlySet<number>;
  /** A call whose question is already shown by its card has no row of its own. */
  covered(call: E): boolean;
}

/**
 * Entries that lay out together: the neighbours a row can fold into. A call
 * joins the calls beside it, an error the errors beside it and a line the lines beside it. Everything else
 * stands alone. A re-sent turn's attempts never share a block, so a run never
 * spans two of them.
 */
function blockOf(e: Entry): string | null {
  if (e.kind === 'tool_call') return 'tools';
  if (e.kind === 'error') return 'errors';
  return e.kind === 'line' ? 'lines' : null;
}

export function sameBlock(a: Entry, b: Entry): boolean {
  const block = blockOf(a);
  return block !== null && block === blockOf(b) && a.attempt === b.attempt;
}

/** A note and a message not from the person right after it: the message's row holds the note (`takeNotes`). */
function heldBy(a: Entry, b: Entry): boolean {
  return isNote(a) && b.kind === 'message' && a.attempt === b.attempt && inboundOf(b) !== null;
}

/**
 * The entries `[from, to]` widened to whole blocks, and to the blocks beside them. A message not
 * from the person and the lines before it are drawn again together, since its row holds the notes
 * among them.
 */
export function blockBounds(
  live: readonly Entry[],
  from: number,
  to: number,
): { from: number; to: number } {
  const joined = (x: Entry, y: Entry): boolean => sameBlock(x, y) || heldBy(x, y);
  let a = Math.max(0, from - 1);
  let b = Math.min(live.length - 1, to + 1);
  while (a > 0 && joined(live[a - 1]!, live[a]!)) a--;
  while (b < live.length - 1 && joined(live[b]!, live[b + 1]!)) b++;
  return { from: a, to: b };
}

const withAttempt = (e: Entry): { attempt?: number } =>
  e.attempt === undefined ? {} : { attempt: e.attempt };

/** The key of the earliest row already drawn within `[rank, lastRank]`: a row that grows keeps its key. */
function inherited(
  previous: readonly Row<Entry>[],
  rank: number,
  lastRank: number,
): RowKey | undefined {
  return previous.find((r) => r.rank >= rank && r.rank <= lastRank)?.key;
}

function entryRow<E extends Entry>(e: E, env: LayoutEnv<E>, notes: readonly E[] = []): EntryRow<E> {
  const handoff = e.voiceHandoff ? env.handoffs.get(e.seq) : undefined;
  return {
    kind: 'entry',
    key: e.key,
    rank: notes[0]?.rank ?? e.rank,
    entry: e,
    ...withAttempt(e),
    ...(handoff ? { handoff } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

function isNote(e: Entry): boolean {
  return e.kind === 'line' && e.line?.type === 'note';
}

/**
 * A message not from the person takes the notes that arrived with it (the run of note lines right
 * before it) out of the lines row above, so its own row holds them: a batch of finished chats is
 * one row, not a line per chat and then the message.
 */
function takeNotes<E extends Entry>(
  rows: Row<E>[],
  before: E | undefined,
  e: E,
  previous: readonly Row<E>[],
): E[] {
  if (inboundOf(e) === null) return [];
  const prev = rows[rows.length - 1];
  if (prev?.kind !== 'lines' || before === undefined) return [];
  const members = prev.entries;
  if (members[members.length - 1] !== before || before.attempt !== e.attempt) return [];
  let k = members.length;
  while (k > 0 && isNote(members[k - 1]!)) k--;
  const notes = members.slice(k);
  if (notes.length === 0) return [];
  rows.pop();
  if (k > 0) rows.push(linesRow(members.slice(0, k), previous));
  return notes;
}

function linesRow<E extends Entry>(
  members: readonly E[],
  previous: readonly Row<E>[],
): LinesRow<E> {
  const first = members[0]!;
  const last = members[members.length - 1]!;
  return {
    kind: 'lines',
    key: inherited(previous, first.rank, last.rank) ?? first.key,
    rank: first.rank,
    entries: members,
    ...withAttempt(first),
  };
}

function sendTarget(c: ToolCall<Entry>): { chatId: string; message: string } | null {
  return c.result ? sendToCall(c.call.tool, c.call.toolArgs) : null;
}

function callsRows<E extends Entry>(
  calls: readonly ToolCall<E>[],
  env: LayoutEnv<E>,
  previous: readonly Row<E>[],
): Row<E>[] {
  const rows: Row<E>[] = [];
  const lone = (c: ToolCall<E>): Row<E> => ({
    kind: 'tool',
    key: c.call.key,
    rank: c.call.rank,
    call: c.call,
    ...(c.result ? { result: c.result } : {}),
    ...withAttempt(c.call),
  });
  for (let i = 0; i < calls.length; i++) {
    const head = calls[i]!;
    if (env.covered(head.call)) continue;
    const { tool, toolArgs } = head.call;
    if (toolOwnsRow(tool, toolArgs)) {
      const send = sendTarget(head);
      const targets: { chatId: string; failed: boolean }[] = [];
      let j = i + 1;
      // The same message sent to several chats is one card naming them all.
      while (send && j < calls.length && sendTarget(calls[j]!)?.message === send.message) {
        const next = sendTarget(calls[j]!)!;
        if (next.chatId !== send.chatId && !targets.some((t) => t.chatId === next.chatId)) {
          targets.push({ chatId: next.chatId, failed: calls[j]!.result?.toolIsError === true });
        }
        j++;
      }
      rows.push(
        targets.length === 0
          ? lone(head)
          : {
              kind: 'sentTo',
              key: inherited(previous, head.call.rank, calls[j - 1]!.call.rank) ?? head.call.key,
              rank: head.call.rank,
              call: head.call,
              ...(head.result ? { result: head.result } : {}),
              targets,
              ...withAttempt(head.call),
            },
      );
      i = j - 1;
      continue;
    }
    let end = i + 1;
    while (
      end < calls.length &&
      (env.covered(calls[end]!.call) ||
        isGroupableToolCall(calls[end]!.call.tool, calls[end]!.call.toolArgs))
    ) {
      end++;
    }
    const run = calls.slice(i, end).filter((c) => !env.covered(c.call));
    if (run.length < 2 || !isGroupableToolCall(tool, toolArgs)) {
      rows.push(lone(head));
      continue;
    }
    const last = run[run.length - 1]!.call;
    rows.push({
      kind: 'toolRun',
      key: inherited(previous, head.call.rank, last.rank) ?? head.call.key,
      rank: head.call.rank,
      calls: run,
      ...withAttempt(head.call),
    });
    i = end - 1;
  }
  return rows;
}

/**
 * The rows for `live[from, to)`, which must be whole blocks. `previous` is what
 * was drawn for those entries before: a row that has grown or changed kind
 * inherits the key of the earliest row it absorbed.
 */
export function layout<E extends Entry>(
  live: readonly E[],
  from: number,
  to: number,
  env: LayoutEnv<E>,
  previous: readonly Row<E>[],
): Row<E>[] {
  const rows: Row<E>[] = [];
  for (let i = from; i < to; ) {
    const e = live[i]!;
    const block = blockOf(e);
    let end = i + 1;
    while (block !== null && end < to && sameBlock(live[end - 1]!, live[end]!)) end++;
    const members = live.slice(i, end);
    if (e.kind === 'tool_call') {
      rows.push(
        ...callsRows(
          members.map((call) => ({
            call,
            ...(env.results.has(call.callId!) ? { result: env.results.get(call.callId!)! } : {}),
          })),
          env,
          previous,
        ),
      );
    } else if (e.kind === 'error') {
      members.forEach((m, k) => {
        const prev = members[k - 1];
        if (!prev || prev.content !== m.content || prev.errorCode !== m.errorCode) {
          rows.push(entryRow(m, env));
        }
      });
    } else if (e.kind === 'line') {
      rows.push(linesRow(members, previous));
    } else if (e.line !== undefined && isQuietLine(e.line)) {
      // A goal turn: the `goal` line beside it is the row.
    } else if (!(e.role === 'assistant' && env.answers.has(e.seq))) {
      rows.push(entryRow(e, env, takeNotes(rows, live[i - 1], e, previous)));
    }
    i = end;
  }
  return rows;
}
