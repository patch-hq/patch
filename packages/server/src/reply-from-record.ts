// The reply to one delivered message, read from the server's record of the
// chat (spec/03 § Cross-chat tools, `patch.reply.request`). The server holds
// every chat's record whichever host runs it, so a caller on any host waits
// here for a chat on any other.
//
// A message delivered with `localId` becomes the chat's user message carrying
// that id, written as the turn that takes it starts (or into a running turn
// that steers it in). Its reply is what the chat's agent said after it, up to
// the end of the turn that took it: the first turn boundary at or past the
// message's seq, since a turn's end sits at the chat's highest seq when it
// ended. A failed turn, or a `chat.error` that names the message, is a failure,
// never an empty answer.

import type { RecordStore } from './record-store.js';

export type RecordedReply =
  | { state: 'waiting' }
  | { state: 'answered'; text: string }
  | { state: 'failed'; message: string };

/** A delivered message is looked for among the chat's latest this many messages, once; then its seq is kept. */
export const ASKED_WINDOW = 100;
const SCAN_PAGE = 200;

/** The seq of the user message delivered with `localId` (by the chat `from`, when named), once the record holds it. */
export async function askedAt(
  records: Pick<RecordStore, 'latest'>,
  chatId: string,
  localId: string,
  from?: string,
): Promise<number | undefined> {
  const recent = await records.latest(chatId, { types: ['chat.message'], limit: ASKED_WINDOW });
  const asked = recent.find(
    (e) =>
      e.type === 'chat.message' &&
      e.role === 'user' &&
      e.localId === localId &&
      (from === undefined || e.from?.chatId === from),
  );
  return asked?.type === 'chat.message' ? asked.seq : undefined;
}

export async function replyFromRecord(
  records: Pick<RecordStore, 'latest' | 'since' | 'turnFrom'>,
  chatId: string,
  localId: string,
): Promise<RecordedReply> {
  const at = await askedAt(records, chatId, localId);
  return at === undefined ? { state: 'waiting' } : replyAfter(records, chatId, at);
}

/** What the chat said in answer to the message at `at`. */
export async function replyAfter(
  records: Pick<RecordStore, 'since' | 'turnFrom'>,
  chatId: string,
  at: number,
): Promise<RecordedReply> {
  const ended = (await records.turnFrom(chatId, at))?.ended;
  const said: string[] = [];
  for (let after = at; ; ) {
    const page = await records.since(chatId, after, SCAN_PAGE);
    for (const e of page.entries) {
      const seq = (e as { seq?: number }).seq ?? -1;
      if (ended !== undefined && seq > ended.seq) break;
      if (e.type === 'chat.error' && (e.causeSeq !== undefined ? e.causeSeq === at : true)) {
        return { state: 'failed', message: e.error.message };
      }
      if (
        e.type === 'chat.message' &&
        e.role === 'assistant' &&
        typeof e.content === 'string' &&
        // What a voice call said into the chat while the agent worked is not the agent's answer.
        !e.content.startsWith('[voice')
      ) {
        said.push(e.content);
      }
    }
    const last = page.entries.at(-1) as { seq?: number } | undefined;
    if (!page.more || last?.seq === undefined || (ended !== undefined && last.seq >= ended.seq)) {
      break;
    }
    after = last.seq;
  }
  if (!ended) return { state: 'waiting' };
  if (ended.outcome === 'failed' || ended.outcome === 'interrupted') {
    return { state: 'failed', message: ended.error?.message ?? `the turn ended ${ended.outcome}` };
  }
  return { state: 'answered', text: said.join('\n') };
}
