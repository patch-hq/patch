import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  DECISION_STATUSES,
  DecisionView,
  decisionAnswerProblem,
  decisionNoticeText,
  decisionSendsTurn,
  formatDecisionTurn,
  offerAccepted,
  type DecisionAction,
  type DecisionCardInput,
  type DecisionImage,
  type DecisionStatus,
} from '@patch/wire';
import type { ChatState } from '../chatState.js';
import type { ChatPart } from './context.js';

/** A card as the host keeps it: the view surfaces get, plus how it was settled. */
export const StoredDecision = DecisionView.extend({
  status: z.enum(DECISION_STATUSES),
  settledAt: z.number().int().optional(),
  /** The answer as the agent was told it, for `patch_decisions`. */
  answer: z.string().optional(),
});
export type StoredDecision = z.infer<typeof StoredDecision>;

/** Settled cards kept for `patch_decisions`; open ones are always kept. */
const SETTLED_KEPT = 50;

export class DecisionError extends Error {
  constructor(
    readonly code: 'decision_not_found' | 'decision_not_open' | 'decision_answer_invalid',
    message: string,
  ) {
    super(message);
  }
}

export function openDecisions(s: Pick<ChatState, 'decisions'>): StoredDecision[] {
  return s.decisions.filter((d) => d.status === 'open');
}

export function hasOpenDecisions(s: Pick<ChatState, 'decisions'>): boolean {
  return s.decisions.some((d) => d.status === 'open');
}

/** What surfaces get on `chat.state`: the open cards, without host bookkeeping. */
export function decisionViews(s: Pick<ChatState, 'decisions'>): DecisionView[] {
  return openDecisions(s).map(({ status: _s, settledAt: _t, answer: _a, ...view }) => view);
}

export type ChatDecisionsHost = ChatPart<'pump' | 'lifecycle' | 'hostFacts'>;

/** Switches a feature on for the account when its offer is accepted (spec/09 § Offering a feature that is off). */
export type OfferSwitch = (feature: string) => Promise<void>;

/** A chat's decision cards (spec/09 § `patch_decide`): posted by the agent, settled by the user. */
export class ChatDecisions {
  private switchOn: OfferSwitch | null = null;

  constructor(private readonly host: ChatDecisionsHost) {}

  /** Set once the link to the server is assembled: how an accepted offer reaches the account settings. */
  setOfferSwitch(fn: OfferSwitch): void {
    this.switchOn = fn;
  }

  /** Store cards the agent posted (already validated, images already published). Returns their ids. */
  post(
    chatId: string,
    cards: ReadonlyArray<{ card: DecisionCardInput; images: DecisionImage[]; offer?: string }>,
  ): string[] {
    const state = this.host.chatState.require(chatId);
    const createdAt = this.host.now();
    const added: StoredDecision[] = cards.map(({ card, images, offer }) => {
      const { images: _paths, ...rest } = card;
      return {
        ...rest,
        ...(offer !== undefined ? { offer } : {}),
        id: randomUUID(),
        createdAt,
        ...(images.length > 0 ? { images } : {}),
        status: 'open',
      };
    });
    this.commit(chatId, state, [...state.decisions, ...added]);
    this.host.lifecycle.unarchiveForNotify(chatId);
    return added.map((d) => d.id);
  }

  /** The user settled a card from a surface. */
  async settle(chatId: string, decisionId: string, action: DecisionAction): Promise<void> {
    const state = this.host.chatState.require(chatId);
    const card = this.openCard(state, decisionId);
    const problem =
      action.draft !== undefined && card.draft === undefined
        ? 'this card has no draft to edit'
        : decisionAnswerProblem(card, action);
    if (problem !== null) throw new DecisionError('decision_answer_invalid', problem);
    // An accepted offer switches its feature on before the agent hears yes, so it can use it at once.
    // A switch that fails leaves the card open and says why.
    if (offerAccepted(card, action)) {
      if (this.switchOn === null) {
        throw new DecisionError(
          'decision_answer_invalid',
          'this host cannot switch features on yet',
        );
      }
      await this.switchOn(card.offer!);
    }
    const sends = decisionSendsTurn(card, action);
    const status: DecisionStatus =
      action.action === 'dismiss' ? 'dismissed' : sends ? 'answered' : 'acknowledged';
    const turn = sends ? formatDecisionTurn(card, action) : undefined;
    // Marked before the turn is queued, so a second settle of the same card is refused at once.
    this.mark(chatId, state, decisionId, status, turn);
    if (turn === undefined) {
      this.notice(chatId, status as 'dismissed' | 'acknowledged', card.title);
      return;
    }
    try {
      // The user's own reply: a person turn, queued behind a running one like any message.
      await this.host.pump.sendInput({
        chatId,
        message: turn,
        localId: randomUUID(),
        fromUser: true,
      });
    } catch (err) {
      // The agent never heard it: the card goes back up rather than reading as answered.
      this.reopen(chatId, decisionId);
      throw err;
    }
  }

  private reopen(chatId: string, id: string): void {
    const state = this.host.chatState.require(chatId);
    this.commit(
      chatId,
      state,
      state.decisions.map((d) => {
        if (d.id !== id) return d;
        const { settledAt: _t, answer: _a, ...open } = d;
        return { ...open, status: 'open' as const };
      }),
    );
  }

  /** The agent withdraws cards that no longer apply; returns the ids that were not open. */
  withdraw(chatId: string, ids: readonly string[]): string[] {
    const state = this.host.chatState.require(chatId);
    const notOpen: string[] = [];
    for (const id of ids) {
      const card = state.decisions.find((d) => d.id === id);
      if (!card || card.status !== 'open') {
        notOpen.push(id);
        continue;
      }
      this.mark(chatId, state, id, 'withdrawn');
      this.notice(chatId, 'withdrawn', card.title);
    }
    return notOpen;
  }

  /** Newest first, for `patch_decisions`. */
  /** Whether the chat has a needs-you card open. */
  hasOpenCard(chatId: string): boolean {
    return hasOpenDecisions(this.host.chatState.require(chatId));
  }

  list(chatId: string): StoredDecision[] {
    return [...this.host.chatState.require(chatId).decisions].reverse();
  }

  private openCard(state: ChatState, id: string): StoredDecision {
    const card = state.decisions.find((d) => d.id === id);
    if (!card) throw new DecisionError('decision_not_found', `no decision ${id} in this chat`);
    if (card.status !== 'open') {
      throw new DecisionError('decision_not_open', `that decision is already ${card.status}`);
    }
    return card;
  }

  private mark(
    chatId: string,
    state: ChatState,
    id: string,
    status: DecisionStatus,
    answer?: string,
  ): void {
    const settledAt = this.host.now();
    this.commit(
      chatId,
      state,
      state.decisions.map((d) =>
        d.id === id ? { ...d, status, settledAt, ...(answer !== undefined ? { answer } : {}) } : d,
      ),
    );
  }

  private notice(
    chatId: string,
    status: 'dismissed' | 'acknowledged' | 'withdrawn',
    title: string,
  ): void {
    const text = decisionNoticeText(status, title);
    this.host.events.notice(chatId, text, { type: 'notice', text });
  }

  private commit(chatId: string, state: ChatState, all: StoredDecision[]): void {
    const settled = all.filter((d) => d.status !== 'open');
    const drop = new Set(settled.slice(0, Math.max(0, settled.length - SETTLED_KEPT)));
    const decisions = all.filter((d) => !drop.has(d));
    state.decisions = decisions;
    this.host.metaStore.update(chatId, (m) => ({ ...m, decisions }));
    state.lastUpdated = this.host.now();
    // Open cards are a fact the server's status reads, so the facts go before the state.
    this.host.hostFacts.emit(chatId);
    this.host.emitState(chatId);
  }
}
