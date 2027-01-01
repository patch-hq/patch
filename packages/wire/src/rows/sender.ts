import type { ChatMessageEvent, ChatSender } from '../events.js';
import type { Panel, TriggerSource } from '../line.js';
import { inboundOf } from './inbound.js';
import { lineOf, sentFrom } from './lineOf.js';

/** Who sent a message, as an agent reading the chat is told it (spec/04 § Messages not from the person). */
export type MessageSender =
  | { kind: 'person' }
  /** The chat's own agent. */
  | { kind: 'agent' }
  | ({ kind: 'chat' } & ChatSender)
  /** Patch: what it was doing, and that thing's own name or note when it has one. */
  | { kind: 'patch'; source?: TriggerSource | Panel | 'background_task'; detail?: string };

/** What a message from before `line` says started it, in its own typed fields. */
function startedBefore(e: ChatMessageEvent): TriggerSource | null {
  if (e.jobTrigger) return 'job';
  if (e.hookTrigger) return 'hook';
  if (e.goalTrigger) return 'goal';
  return e.origin === 'machine' ? 'automated' : null;
}

/** Read from the typed fields the message was recorded with, never from what it says. */
export function senderOf(e: ChatMessageEvent): MessageSender {
  if (e.role === 'assistant') return { kind: 'agent' };
  if (e.role !== 'user') return { kind: 'patch' };
  const from = sentFrom(e);
  if (from) return { kind: 'chat', chatId: from.chatId, title: from.title };
  const line = lineOf(e);
  if (line === null) {
    const source = startedBefore(e);
    return source === null ? { kind: 'person' } : { kind: 'patch', source };
  }
  if (line.type === 'agent_returned') return { kind: 'chat', chatId: line.id, title: line.title };
  if (line.type === 'background_task') {
    return { kind: 'patch', source: line.type, detail: line.description };
  }
  if (line.type !== 'trigger') return { kind: 'patch' };
  if (inboundOf({ line }) === null) return { kind: 'person' };
  return {
    kind: 'patch',
    source: e.panel ?? line.source,
    ...(line.detail !== undefined ? { detail: line.detail } : {}),
  };
}
