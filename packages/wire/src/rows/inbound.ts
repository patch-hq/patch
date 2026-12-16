// A message that reached a chat from somewhere other than the person: another
// chat's `patch_send_to`, or a turn Patch started itself (a job, a wake, a
// watch, a hook's block, the goal judge, the Manager's finished chats). Every
// surface draws it as one collapsed row saying where it came from, and the
// agent is told the same thing in front of the message (spec/04 § Messages
// not from the person), so neither the person nor the agent mistakes it for
// something the person wrote.

import { parseChatSend } from '../chat-send.js';
import type { SystemLine, SystemLineOf, TriggerSource } from '../line.js';
import { describeTrigger, type LineIcon } from './describeLine.js';
import { firstLine } from './lineText.js';

/** Sources a person started with a control of their own (Send on a Pad, Done, Reject): theirs, not Patch's. */
const PERSON_STARTED: ReadonlySet<TriggerSource> = new Set(['pad', 'user_done', 'user_rejected']);

export type Inbound =
  | {
      kind: 'from';
      /** The sending chat, which the row opens. */
      chatId: string;
      /** The sending chat's name when it sent; null when it had none. */
      title: string | null;
      message: string;
    }
  | {
      kind: 'automatic';
      /** What it is, in the words its line uses: "Scheduled wake", "Chats finished". */
      what: string;
      icon: LineIcon;
      /** The trigger's own one-line detail, when it has one. */
      detail?: string;
      /** What the agent was sent. */
      body: string;
      /** The generic machine turn, with nothing more specific to say. */
      generic: boolean;
      /** The webhook request that fired it (spec/08 § Subscriptions). */
      event?: InboundEvent;
    };

/** A webhook request as its row shows it: the fields a person reads, and the request whole. */
export interface InboundEvent {
  /** The webhook that took the request ("Phone"). */
  sender?: string;
  from?: string;
  subject?: string;
  preview?: string;
  /** The request body as JSON. */
  raw: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Text a mail service HTML-escaped, as it reads. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (m, dec, hex, name) =>
    name !== undefined
      ? (ENTITIES[name.toLowerCase()] ?? m)
      : String.fromCodePoint(Number.parseInt(dec ?? hex, dec !== undefined ? 10 : 16)),
  );
}

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? decodeEntities(v) : undefined;

/** The request a webhook delivered, read for its row: the body's own `from`, `subject` and `preview` (or `snippet`). */
function eventOf(event: Record<string, unknown>): InboundEvent {
  const body = typeof event.payload === 'object' && event.payload !== null ? event.payload : event;
  const field = (name: string): unknown => (body as Record<string, unknown>)[name];
  const sender = (event.webhook as { name?: unknown } | undefined)?.name;
  const from = text(field('from'));
  const subject = text(field('subject'));
  const preview = text(field('preview')) ?? text(field('snippet'));
  return {
    ...(typeof sender === 'string' ? { sender } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(subject !== undefined ? { subject } : {}),
    ...(preview !== undefined ? { preview } : {}),
    raw: JSON.stringify(body, null, 2),
  };
}

/** "Amazon <a@b.c>" is "Amazon"; an address alone stays as it is. */
function senderName(from: string): string {
  return /^"?([^"<]+?)"?\s*<[^>]*>$/.exec(from)?.[1] ?? from;
}

/** What a message is when it did not come from the person, or null when it did. */
export function inboundOf(e: {
  kind?: string;
  role?: string;
  content?: string;
  line?: SystemLine;
}): Inbound | null {
  const { line } = e;
  if (line !== undefined) return line.type === 'trigger' ? automaticOf(line) : null;
  if (e.kind !== undefined && e.kind !== 'message') return null;
  if (e.role !== 'user') return null;
  const send = parseChatSend(e.content ?? '');
  return send ? { kind: 'from', ...send } : null;
}

function automaticOf(line: SystemLineOf<'trigger'>): Inbound | null {
  if (PERSON_STARTED.has(line.source)) return null;
  if (line.event !== undefined) {
    const event = eventOf(line.event);
    const summary = [event.from && senderName(event.from), event.subject]
      .filter(Boolean)
      .join(' · ');
    return {
      kind: 'automatic',
      what: line.detail ?? 'Webhook',
      icon: 'eye',
      ...(summary !== '' ? { detail: summary } : {}),
      body: line.body,
      generic: false,
      event,
    };
  }
  const view = describeTrigger(line);
  return {
    kind: 'automatic',
    what: view.label,
    icon: view.icon,
    ...(view.detail !== undefined ? { detail: view.detail } : {}),
    body: line.body,
    generic: line.source === 'automated',
  };
}

/** The row's chip: "From" for another chat, "Automatic" for Patch. */
export function inboundChip(i: Inbound): 'From' | 'Automatic' {
  return i.kind === 'from' ? 'From' : 'Automatic';
}

/** The one-line summary a collapsed row shows after its name. */
export function inboundSummary(i: Inbound): string {
  if (i.kind === 'from') return firstLine(i.message);
  return i.detail ?? firstLine(i.body);
}

/**
 * The source as the agent is told it, chip and name together: `From: <chat>`, or what Patch
 * started it with. Null for a machine turn with nothing more specific to say.
 */
export function inboundSource(i: Inbound): string | null {
  if (i.kind === 'from') return `From: ${i.title ?? `chat ${i.chatId}`}`;
  if (i.event?.sender !== undefined) return `${i.event.sender} webhook`;
  return i.generic ? null : i.what;
}

/** One note folded into an inbound row: a finished chat's name and its last reply. */
export interface InboundItem {
  label: string;
  text: string;
}

const FINISHED_PREFIX = 'Finished · ';

/** The notes that arrived with a message, as the items its row lists. */
export function inboundItems(notes: readonly { line?: SystemLine }[]): InboundItem[] {
  return notes.flatMap((n) => {
    const line = n.line;
    if (line?.type !== 'note') return [];
    const label = line.label.startsWith(FINISHED_PREFIX)
      ? line.label.slice(FINISHED_PREFIX.length)
      : line.label;
    return [{ label, text: line.text }];
  });
}

/** A finished chat's note body leads with its ids and folder; the row shows the reply under "Last reply:". */
export function inboundItemSummary(item: InboundItem): string {
  const at = item.text.indexOf('Last reply:');
  return firstLine(at >= 0 ? item.text.slice(at + 'Last reply:'.length) : item.text);
}

/** "A, B and 3 more": the names in a folded batch, for its collapsed row. */
export function inboundNames(items: readonly InboundItem[], shown = 2): string {
  const names = items.map((i) => i.label);
  if (names.length <= shown + 1) {
    return names.length <= 1
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }
  return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;
}
