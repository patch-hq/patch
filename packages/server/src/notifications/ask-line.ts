// What a chat that needs the user is asking, one line each, as the user could act on it without opening the
// chat. An ask's key names it for as long as it stays open, so a push can tell a new ask from one already told.

import {
  labelText,
  requestView,
  stripMarkdown,
  type ChatSummary,
  type NotifyActions,
  type WireEvent,
} from '@patch/wire';
import { QUESTION_TOOL } from '../record-rows.js';

export interface Ask {
  key: string;
  line: string;
  actions?: NotifyActions;
  /** The decision card this ask is, or a to-do item on; a tap opens that card. */
  cardId?: string;
}

type PermissionRequest = Extract<WireEvent, { type: 'chat.permission_request' }>;

interface QuestionArgs {
  questions?: { question?: unknown; options?: { label?: unknown }[]; multiSelect?: unknown }[];
}

const MOST_BUTTONS = 3;

/** The first question's text and, when it can be answered by a button, its option labels. */
function questionOf(args: unknown): { text: string; options: string[] | null } | null {
  const list = (args as QuestionArgs | null)?.questions;
  const first = Array.isArray(list) ? list[0] : undefined;
  if (typeof first?.question !== 'string' || first.question === '') return null;
  const labels = (first.options ?? []).map((o) => o.label);
  const single = list!.length === 1 && first.multiSelect !== true;
  const buttons =
    single &&
    labels.length > 0 &&
    labels.length <= MOST_BUTTONS &&
    labels.every((l): l is string => typeof l === 'string' && l !== '');
  return { text: first.question, options: buttons ? (labels as string[]) : null };
}

/** The longest request a notification shows whole: about three lines on a phone. */
const MAX_REQUEST_CHARS = 140;
const BETWEEN = '·';
/** How `requestView` shows a character that is hidden, or that turns its neighbours round. */
const MARKED = /‹U\+[0-9A-F]{4,}›/;

/**
 * What the tool was given, as its card says it, in one line. `whole` when the line is all of the card, so it can be
 * approved from the notification; otherwise it is the start of it, and the card is opened to answer.
 */
function requestLine(request: PermissionRequest['request']): { line: string; whole: boolean } {
  const { tool, about, details } = requestView(request);
  const parts = [
    `Permission: ${tool}`,
    ...(about === undefined ? [] : [about]),
    ...details
      .filter((d) => d.kind !== 'diff')
      .map((d) => (d.kind === 'command' ? d.value : `${labelText(d)}: ${d.value}`).trimEnd()),
  ];
  const text = parts.join(` ${BETWEEN} `);
  let line = [...text].slice(0, MAX_REQUEST_CHARS).join('');
  // Every surface takes markdown out of a notification, which must not change what a request says.
  while (stripMarkdown(line) !== line) line = line.slice(0, -1);
  const whole =
    line === text &&
    !MARKED.test(text) &&
    details.every((d) => d.kind !== 'diff') &&
    // Or one part could pass for two.
    parts.every((p) => !p.includes(BETWEEN));
  return { line: line === text ? line : `${line}…`, whole };
}

function requestAsk(r: PermissionRequest): Ask {
  // Its card says what would run, which a line cannot: it is answered in the chat.
  const { sensitive } = r.request;
  if (sensitive) return { key: r.requestId, line: `Permission: ${sensitive.title}` };
  if (r.request.tool === QUESTION_TOOL) {
    const q = questionOf(r.request.args);
    if (q === null) return { key: r.requestId, line: 'has a question for you' };
    return {
      key: r.requestId,
      line: q.text,
      actions: {
        kind: 'question',
        requestId: r.requestId,
        questionText: q.text,
        ...(q.options ? { options: q.options } : {}),
      },
    };
  }
  const { line, whole } = requestLine(r.request);
  return {
    key: r.requestId,
    line,
    ...(whole ? { actions: { kind: 'permission', requestId: r.requestId } } : {}),
  };
}

/** Every open ask of a chat: approvals and questions the turn is parked on, a hand-off, open cards (a to-do list asks one line per item left), and a question an older host declared. */
export function openAsks(row: ChatSummary, requests: readonly WireEvent[]): Ask[] {
  const asks = requests
    .filter((r): r is PermissionRequest => r.type === 'chat.permission_request')
    .map(requestAsk);
  const handoff = row.chatStatus?.waitingOn === 'handoff' ? row.chatStatus.message : undefined;
  if (handoff) asks.push({ key: `handoff:${handoff}`, line: `In the browser: ${handoff}` });
  for (const card of row.decisions ?? []) {
    if (card.items === undefined) {
      asks.push({ key: `card:${card.id}`, line: card.title, cardId: card.id });
      continue;
    }
    for (const item of card.items.filter((i) => !i.done)) {
      asks.push({ key: `item:${item.id}`, line: item.text, cardId: card.id });
    }
  }
  if (row.statusKind === 'question' && row.statusDeclared === true && row.statusSummary) {
    asks.push({ key: `declared:${row.statusSummary}`, line: row.statusSummary });
  }
  return asks;
}
