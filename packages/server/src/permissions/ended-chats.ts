// What a chat's ending does to the requests waiting on it: an errored chat only stopped, so its requests stay for
// the person to answer; an archived or deleted one is over, so its cards close and the host is told.

import type { ChatStatus, WireEvent } from '@patch/wire';
import type { Approvals } from './approvals.js';
import type { HostCards } from './host-cards.js';
import type { Levels } from './levels.js';
import type { RestrictedTurns } from './restricted-turns.js';

export interface EndedChatsDeps {
  approvals: Pick<Approvals, 'forgetChat'>;
  hostCards: Pick<HostCards, 'forgetChat'>;
  levels: Pick<Levels, 'forget'>;
  restrictedTurns: Pick<RestrictedTurns, 'forget'>;
  toHost: (hostId: string, event: WireEvent) => void;
  toApps: (event: WireEvent) => void;
}

export function chatsMoved(
  { approvals, hostCards, levels, restrictedTurns, toHost, toApps }: EndedChatsDeps,
  moved: readonly { chatId: string; status: ChatStatus }[],
): void {
  for (const { chatId, status } of moved) {
    if (status !== 'archived' && status !== 'deleted') continue;
    hostCards.forgetChat(chatId);
    for (const { id, cardChatId, hostId } of approvals.forgetChat(chatId)) {
      // The host closes the card as a denial, and every app closes it as one nothing was run for.
      const closed = {
        type: 'chat.permission_response',
        chatId: cardChatId,
        requestId: id,
      } as const;
      toHost(hostId, { ...closed, approve: false, decision: 'deny' });
      toApps({
        ...closed,
        approve: false,
        decision: 'deny',
        withdrawn: true,
        cause: 'ended',
        at: Date.now(),
      });
    }
    if (status !== 'deleted') continue;
    levels.forget(chatId);
    restrictedTurns.forget(chatId);
  }
}
