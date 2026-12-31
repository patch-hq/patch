// What the server knows of a chat beyond its row, and how the row's status reads it. Only a chat with
// something going on has facts held; any other is at rest, and says so by holding none.

import { isDeepStrictEqual } from 'node:util';
import type { ChatStateEvent, ChatStatusInfo, PersonField } from '@patch/wire';
import type { Logger } from 'pino';
import {
  AT_REST,
  deriveStatus,
  emptyFacts,
  isAllowedTransition,
  LOST_CHAT,
  nextStatus,
  type AccountStateLookup,
  type AwayHost,
  type ChatStatusFacts,
} from './chat-status.js';
import type { ChatSummary } from '@patch/wire';

/** Where the status reads the world outside the row: the queue, the accounts and whether a host is away. */
export interface StatusLookups {
  owed: (chatId: string) => boolean;
  accountState: AccountStateLookup;
  awayOf: (hostId: string) => AwayHost | null;
  /** The fields of a chat a person's change to which the host, stamped `applied`, had not yet applied. */
  heldFields: (
    hostId: string,
    chatId: string,
    applied: { epoch: string; through: number } | undefined,
  ) => ReadonlySet<PersonField>;
}

export const NO_LOOKUPS: StatusLookups = {
  owed: () => false,
  accountState: () => undefined,
  awayOf: () => null,
  heldFields: () => new Set(),
};

/**
 * True when the facts say nothing is going on, so none need keeping. A host states its facts in its own key
 * order and with fields of its own (`lastEnd`, `waitingForConnection`), so they are read by value.
 */
export function isAtRest({ host, heldExpired, lost }: ChatStatusFacts): boolean {
  const { lastEnd, waitingForConnection, ...rest } = host;
  return (
    heldExpired === null &&
    lost === null &&
    !lastEnd &&
    !waitingForConnection &&
    isDeepStrictEqual(rest, AT_REST)
  );
}

/** A chat's facts when none are held: the host's are at rest, and the server's own are read from the status they caused. */
export function factsOfRow(row: ChatSummary | undefined): ChatStatusFacts {
  const status = row?.chatStatus;
  if (status?.state !== 'failed') return emptyFacts();
  const message = status.message ?? '';
  return {
    ...emptyFacts(),
    ...(status.reason === 'held_message_expired' ? { heldExpired: message } : {}),
    ...(status.reason === LOST_CHAT ? { lost: message } : {}),
  };
}

/**
 * The row with the status its facts give. The same row object comes back when nothing moved. A change
 * outside the allowed transitions is applied and logged as a fault, unless it is the server's own.
 */
export function withStatus(
  row: ChatSummary,
  facts: ChatStatusFacts,
  look: StatusLookups,
  now: number,
  opts: { own: boolean; logger: Pick<Logger, 'warn'> },
): ChatSummary {
  const target = deriveStatus(
    facts,
    look.owed(row.chatId),
    look.accountState,
    row.hostId !== undefined ? look.awayOf(row.hostId) : null,
  );
  const prev = row.chatStatus;
  if (prev && !opts.own && !isAllowedTransition(prev.state, target.state)) {
    opts.logger.warn(
      { chatId: row.chatId, from: prev.state, to: target.state },
      'chat-state: a status change outside the allowed transitions',
    );
  }
  const chatStatus: ChatStatusInfo = nextStatus(prev ?? null, target, now);
  return JSON.stringify(prev) === JSON.stringify(chatStatus) ? row : { ...row, chatStatus };
}

export type TurnDetails = Pick<ChatStateEvent, 'turnOrigin' | 'stoppedBy' | 'turnSummary'>;
