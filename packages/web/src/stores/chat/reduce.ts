import type { WireEvent } from '@patch/wire';
import { createDraft, lastIndexWhere, ownTimeline } from './draft.js';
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

/** The entry carries a provider id, so an edit or side thread can fork at it (spec/04 § Forking). */
function markBranchable(d: Draft, event: WireEvent): void {
  const { branchable, seq, chatId } = event as {
    branchable?: unknown;
    seq?: unknown;
    chatId?: unknown;
  };
  if (branchable !== true || typeof seq !== 'number' || typeof chatId !== 'string') return;
  const at = lastIndexWhere(d.timelines[chatId] ?? [], (e) => e.seq === seq);
  if (at >= 0 && !d.timelines[chatId]![at]!.branchable) {
    ownTimeline(d, chatId)[at] = { ...d.timelines[chatId]![at]!, branchable: true };
  }
}

/** Apply events in order to a working copy of `state`; null when no event was handled, so nothing should commit. */
export function reduceEvents(
  state: DraftState,
  events: readonly WireEvent[],
  now: number = Date.now(),
): Draft | null {
  const d = createDraft(state, now);
  let handled = false;
  for (const event of events) {
    const handle = HANDLERS[event.type];
    if (!handle || shouldIgnore(d, event)) continue;
    handle(d, event);
    markBranchable(d, event);
    handled = true;
  }
  return handled ? d : null;
}
