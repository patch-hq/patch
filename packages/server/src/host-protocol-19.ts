// What this server does for a host that speaks protocol 19, which reads no `chat` or `mcp-app`
// source and both writes and reads who sent a cross-chat message in its text. All of it goes when
// MIN_HOST_PROTOCOL reaches 20.

import { RESTRICTING_PROTOCOL } from './jobs/outside-access.js';
import type { ChatSender, WireEvent } from '@patch/wire';

/** The first protocol on which a host reads a `chat` or `mcp-app` source and sends a message bare. */
const TYPED_SENDER_PROTOCOL = 20;

/** The sender as a 19 host reads it: in front of the message, on one line, the title without a `]`. */
function tagged(sender: ChatSender, message: string): string {
  const title = (sender.title ?? '').replace(/[\s\]]+/g, ' ').trim();
  return `[from ${title === '' ? '' : `${title}; `}chat ${sender.chatId}] ${message}`;
}

/**
 * A frame as a host on `protocol` can read it. A 19 host refuses a `chat.input` whose source kind
 * it does not know and the message is lost, so it gets the turn without that source and marked as a
 * machine's: it frames and draws it as automatic, never as the person's. It reads who sent a
 * cross-chat message only from the text, so the sender the server verified is written there.
 */
export function readableByHost(event: WireEvent, protocol: number): WireEvent {
  if (
    protocol < RESTRICTING_PROTOCOL &&
    (event.type === 'chat.input' || event.type === 'chat.spawn_request') &&
    event.source?.kind === 'job' &&
    event.source.access !== undefined
  ) {
    // Its strict schema would refuse the field; it gives full access anyway.
    const { access: _access, ...source } = event.source;
    return readableByHost({ ...event, source }, protocol);
  }
  if (protocol >= TYPED_SENDER_PROTOCOL) return event;
  if (event.type === 'patch.send_to' && event.source !== undefined) {
    const { source, ...readable } = event;
    return { ...readable, message: tagged(source, event.message) };
  }
  if (event.type !== 'chat.input') return event;
  if (event.source?.kind !== 'chat' && event.source?.kind !== 'mcp-app') return event;
  const { source, ...readable } = event;
  const message = source.kind === 'chat' ? tagged(source, event.message) : event.message;
  return { ...readable, message, origin: 'machine' };
}

const SENDER_TAG = /^\[from (?:[^\n]*?; )?chat ([^\s\]]+)\] /;

/**
 * A frame as a host on `protocol` meant it. A 19 host writes `[from <title>; chat <id>] ` in front
 * of a message it sends to another chat; the server states the sender itself, so the tag comes off
 * where it names the chat the frame says it is from, and any other text stays as written.
 */
export function meantByHost(event: WireEvent, protocol: number): WireEvent {
  if (protocol >= TYPED_SENDER_PROTOCOL || event.type !== 'patch.send_to') return event;
  const tag = SENDER_TAG.exec(event.message);
  return tag?.[1] === event.sourceChatId
    ? { ...event, message: event.message.slice(tag[0].length) }
    : event;
}
