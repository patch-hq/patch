// What the server makes of a host's frames (spec/12 § Chat status). A host no
// longer says whether a chat is running: it states the facts it holds for each
// chat (`host.chat_facts`), and the server derives the status and stamps its
// old-style `activity` on each `chat.state`. Tests that check what a turn looks
// like downstream read the frames through this, the same reading the server's
// `legacyActivity` gives.

import type { ChatActivity, HostChatFacts, OwedLimit, WireEvent } from '@patch/wire';

/** The facts a host last stated for a chat, in `events`. */
export function lastFacts(events: readonly WireEvent[], chatId: string): HostChatFacts | undefined {
  let found: HostChatFacts | undefined;
  for (const e of events) {
    if (e.type !== 'host.chat_facts') continue;
    found = e.chats.find((c) => c.chatId === chatId) ?? found;
  }
  return found;
}

/** The limit the host last said holds a chat's owed turn (any chat when none is named); null when none. */
export function lastOwed(events: readonly WireEvent[], chatId?: string): OwedLimit | null {
  let found: OwedLimit | null = null;
  for (const e of events) {
    if (e.type !== 'host.chat_facts') continue;
    for (const c of e.chats) if (chatId === undefined || c.chatId === chatId) found = c.owed;
  }
  return found;
}

/**
 * Each `chat.state` in `events`, with the activity the server would put on it.
 * `from` keeps only the frames at or after that index, read with everything
 * before it as context.
 */
export function asServerSees(events: readonly WireEvent[], from = 0): WireEvent[] {
  const facts = new Map<string, HostChatFacts>();
  const out: WireEvent[] = [];
  for (const [index, e] of events.entries()) {
    if (e.type === 'host.chat_facts') {
      for (const c of e.chats) facts.set(c.chatId, c);
    } else if (e.type === 'chat.state') {
      const f = facts.get(e.chatId);
      let activity: ChatActivity = 'idle';
      if (f) {
        if (f.turns.length > 0)
          activity = f.requests.length > 0 ? 'awaiting-permission' : 'running';
        else if (f.requests.some((r) => !r.question)) activity = 'awaiting-permission';
        else if (f.pending > 0) activity = 'running';
        else if (f.failed) activity = 'errored';
      }
      if (index >= from) out.push({ ...e, activity });
    }
  }
  return out;
}

/** The activities the server shows for one chat, a repeat of the last counted once. */
export function serverActivities(events: readonly WireEvent[], chatId: string): ChatActivity[] {
  return asServerSees(events)
    .filter((e) => e.type === 'chat.state' && e.chatId === chatId)
    .map((e) => (e as { activity: ChatActivity }).activity)
    .filter((a, i, all) => i === 0 || all[i - 1] !== a);
}
