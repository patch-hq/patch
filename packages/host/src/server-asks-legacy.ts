// A server below protocol 28 answers a chat list, a search or an activity read without the `requestId`, so its
// answer is matched to the oldest ask of that type for the same chat. Delete this file, and `legacy` on the asks
// that name it, when `MIN_SERVER_PROTOCOL` reaches 28; the test beside it fails then.

import type { WireEvent } from '@patch/wire';

export const LEGACY_ANSWERS_BELOW_PROTOCOL = 28;

interface Asked {
  requestId: string;
  response: string;
  sourceChatId: string;
  /** Called when an answer was given this ask's id, so the ask can tell its answer lacked one. */
  stamped: () => void;
}

export function createLegacyAnswers() {
  const asked: Asked[] = [];
  return {
    /** Until the returned function is called, an answer of type `response` for `sourceChatId` may lack its id. */
    track(
      requestId: string,
      response: string,
      sourceChatId: string,
      stamped: () => void,
    ): () => void {
      const entry = { requestId, response, sourceChatId, stamped };
      asked.push(entry);
      return () => {
        const at = asked.indexOf(entry);
        if (at !== -1) asked.splice(at, 1);
      };
    },
    /** The answer with the id of the oldest ask it can be for; as it came when it has one or answers none. */
    stamp(event: WireEvent): WireEvent {
      if ((event as { requestId?: string }).requestId !== undefined) return event;
      const chat = (event as { sourceChatId?: string }).sourceChatId;
      const at = asked.findIndex((a) => a.response === event.type && a.sourceChatId === chat);
      if (at === -1) return event;
      // Answered once: a second answer in the same turn of the loop is for the next ask.
      const { requestId, stamped } = asked.splice(at, 1)[0]!;
      stamped();
      return { ...event, requestId } as WireEvent;
    },
  };
}
