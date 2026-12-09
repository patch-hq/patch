import type { WireEvent } from '@patch/wire';
import { applyEvents, entriesOf, factsOf, rowsStateOf } from '@patch/wire/rows';
import { createDraft } from './draft.js';
import type { Draft, DraftState, Handlers } from './draft.js';
import { shouldIgnore } from './guard.js';
import { messageHandlers } from './reduceMessage.js';
import { sideHandlers } from './reduceSide.js';
import { statusHandlers } from './reduceStatus.js';

type Handle = (d: Draft, e: WireEvent) => void;
const HANDLERS: Record<string, Handle | undefined> = {
  ...messageHandlers,
  ...statusHandlers,
  ...sideHandlers,
} as Handlers as Record<string, Handle>;

/**
 * Apply events in order to a working copy of `state`: each handler updates the
 * chat row, then the events of each chat build its transcript in one pass.
 * Null when nothing was handled, so nothing should commit.
 */
export function reduceEvents(state: DraftState, events: readonly WireEvent[]): Draft | null {
  const d = createDraft(state);
  const transcripts = new Map<string, WireEvent[]>();
  let handled = false;
  for (const event of events) {
    if (shouldIgnore(d, event)) continue;
    if ('chatId' in event && typeof event.chatId === 'string') {
      const held = transcripts.get(event.chatId);
      if (held) held.push(event);
      else transcripts.set(event.chatId, [event]);
    }
    const handle = HANDLERS[event.type];
    if (handle) {
      handle(d, event);
      handled = true;
    }
  }
  for (const [chatId, chatEvents] of transcripts) {
    const before = rowsStateOf(state.timelines[chatId] ?? []);
    const facts = factsOf(before, state.chats[chatId], d.branchGraphs[chatId]?.activeBranchId);
    const applied = applyEvents(before, chatEvents, facts);
    d.republished.push(...applied.republished);
    if (applied.state === before) continue;
    d.timelines[chatId] = entriesOf(applied.state);
    handled = true;
  }
  return handled ? d : null;
}
