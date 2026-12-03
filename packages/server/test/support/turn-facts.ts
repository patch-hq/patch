// The facts a host reports about a chat (spec/12 § Chat status), for tests that
// need a chat to be working, finished or failed. A host never says a chat is
// "running"; it says what it holds, and the server decides the status.

import type { HostChatFacts, TurnOutcome, WireEvent } from '@patch/wire';

let next = 0;
const open = new Map<string, string>();

const restFacts = (chatId: string): HostChatFacts => ({
  chatId,
  turns: [],
  requests: [],
  pending: 0,
  owed: null,
  retrying: false,
  interrupted: false,
  declaredQuestion: false,
  toolSince: null,
  failed: null,
  accountId: null,
});
const snapshot = (hostId: string, facts: HostChatFacts): WireEvent => ({
  type: 'host.chat_facts',
  hostId,
  chats: [facts],
});

/** A host's snapshot for one chat: at rest except for what `over` says. */
export function hostSnapshot(
  chatId: string,
  over: Partial<HostChatFacts> = {},
  hostId = 'h1',
): WireEvent {
  return snapshot(hostId, { ...restFacts(chatId), ...over });
}

/** A turn began in `chatId`: the host's facts say it is running. */
export function turnStarted(chatId: string, _at = Date.now(), hostId = 'h1'): WireEvent {
  const turnId = `t${++next}`;
  open.set(chatId, turnId);
  return snapshot(hostId, { ...restFacts(chatId), turns: [{ turnId, branchId: 'main' }] });
}

/** The turn last started in `chatId` ended: the host's facts say how it left the chat. */
export function turnEnded(
  chatId: string,
  outcome: TurnOutcome = 'completed',
  error?: { code: string; message: string },
  _at = Date.now(),
  hostId = 'h1',
): WireEvent {
  open.delete(chatId);
  return snapshot(hostId, {
    ...restFacts(chatId),
    ...(outcome === 'interrupted' ? { interrupted: true } : {}),
    ...(outcome === 'failed' ? { failed: error ?? { code: 'sdk_error', message: 'failed' } } : {}),
  });
}

/**
 * A test that describes a host's chat as running, waiting, idle or errored
 * gets the facts a host reports instead (spec/12 § Chat status): its snapshot
 * of what it holds for the chat. Returns the frames to send, in order, the
 * the snapshot first and the `chat.state` after it without the activity.
 */
export function createHostFacts(hostId = 'h1'): (event: WireEvent) => WireEvent[] {
  return (event) => {
    if (event.type !== 'chat.state' || event.activity === undefined) return [event];
    const { activity, lastError, ...rest } = event;
    const chatId = event.chatId;
    const running = activity === 'running' || activity === 'awaiting-permission';
    const facts: HostChatFacts = {
      ...restFacts(chatId),
      turns: running ? [{ turnId: `ht-${chatId}`, branchId: 'main' }] : [],
      requests: activity === 'awaiting-permission' ? [{ id: `p-${chatId}`, question: false }] : [],
      failed:
        activity === 'errored'
          ? { code: lastError?.code ?? 'sdk_error', message: lastError?.message ?? 'failed' }
          : null,
    };
    // The host's own order: the facts, then the frame that reads them.
    return [{ type: 'host.chat_facts', hostId, chats: [facts] }, rest as WireEvent];
  };
}

/**
 * A test that names a chat's old reading (`activity`, `lastError`) on a
 * `chat.state` gets the server's status for it instead (spec/12 § Chat status),
 * which is all a reader of the stream has.
 */
export function withStatus<T extends Record<string, unknown>>(event: T): T {
  const { activity, lastError, ...rest } = event as Record<string, unknown> & {
    activity?: string;
    lastError?: { code?: string; message?: string };
  };
  if (activity === undefined) return event;
  const failed = {
    reason: lastError?.code ?? 'unknown',
    ...(lastError?.message !== undefined ? { message: lastError.message } : {}),
  };
  const status =
    activity === 'running'
      ? { state: 'running' }
      : activity === 'awaiting-permission'
        ? { state: 'waiting_for_user', reason: 'permission' }
        : activity === 'errored'
          ? { state: 'failed', ...failed }
          : { state: 'idle' };
  return { ...rest, chatStatus: { ...status, since: 0 } } as unknown as T;
}
