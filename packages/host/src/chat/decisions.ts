import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  DECISION_STATUSES,
  DecisionView,
  decisionAnswer,
  decisionAnswerProblem,
  decisionNoticeText,
  decisionSendsTurn,
  formatDecisionTurn,
  formatTickTurn,
  formatTodoReplyTurn,
  type ChatInputEvent,
  type ChatSender,
  type DecisionAction,
  type DecisionCardInput,
  type DecisionImage,
  type DecisionStatus,
} from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { chatInputToSendOptions } from '../sendOptions.js';
import type { ChatPart } from './context.js';

/** How an answer came: the person's message that carried it, or the chat whose agent gave it for them. */
interface Via {
  event?: ChatInputEvent | undefined;
  from?: ChatSender | undefined;
}

/** A card as the host keeps it: the view surfaces get, plus how it was settled. */
export const StoredDecision = DecisionView.omit({ items: true }).extend({
  /** A todo card's items; `withdrawn` ones are the agent's and no longer shown to the user. */
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        text: z.string(),
        state: z.enum(['open', 'ticked', 'withdrawn']),
      }),
    )
    .optional(),
  status: z.enum(DECISION_STATUSES),
  settledAt: z.number().int().optional(),
  /** The answer as the agent was told it, for `patch_decisions`. */
  answer: z.string().optional(),
  /** A restricted chat or turn raised it, so its answer starts restricted work. */
  restricted: z.literal(true).optional(),
  /** The `localId` of the message that answered it, so a redelivery of that message is acknowledged, not refused as an answer to a settled card. */
  answeredBy: z.string().optional(),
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

/** The open cards as the agent is told of them: id and title, and for a todo the items still to do. */
export function openCardsText(s: Pick<ChatState, 'decisions'>): string {
  return openDecisions(s)
    .map((d) => {
      const left = (d.items ?? []).filter((i) => i.state === 'open').map((i) => i.text);
      return `${d.id}: ${d.title}${left.length > 0 ? ` (items left: ${JSON.stringify(left)})` : ''}`;
    })
    .join('; ');
}

/** What surfaces get on `chat.state`: the open cards, without host bookkeeping. */
export function decisionViews(s: Pick<ChatState, 'decisions'>): DecisionView[] {
  return openDecisions(s).map(
    ({
      status: _s,
      settledAt: _t,
      answer: _a,
      restricted: _r,
      answeredBy: _b,
      items,
      ...view
    }) => ({
      ...view,
      ...(items ? { items: viewItems(items) } : {}),
    }),
  );
}

function answerable(card: StoredDecision): DecisionView {
  const [view] = decisionViews({ decisions: [card] });
  return view!;
}

function viewItems(
  items: NonNullable<StoredDecision['items']>,
): NonNullable<DecisionView['items']> {
  return items
    .filter((i) => i.state !== 'withdrawn')
    .map((i) => ({ id: i.id, text: i.text, done: i.state === 'ticked' }));
}

export type ChatDecisionsHost = ChatPart<
  'admission' | 'lifecycle' | 'hostFacts' | 'permissionMode'
>;

/** A chat's decision cards (spec/09 § `patch_decide`): posted by the agent, settled by the user. */
export class ChatDecisions {
  constructor(private readonly host: ChatDecisionsHost) {}

  /** A question declared before questions were cards becomes the same thing as one, so it keeps asking after the upgrade. */
  adoptDeclaredQuestion(chatId: string): void {
    const state = this.host.chatState.require(chatId);
    const declared = state.declaredStatus;
    if (declared?.kind !== 'question') return;
    const card: StoredDecision = {
      id: `question-${declared.at}`,
      kind: 'todo',
      title: declared.items ? declared.text : 'Needs you',
      items: (declared.items ?? [declared.text]).map((text, i) => ({
        id: `question-${declared.at}-${i}`,
        text,
        state: 'open',
      })),
      createdAt: declared.at,
      status: 'open',
    };
    state.declaredStatus = null;
    state.statusKind = null;
    state.statusSummary = null;
    state.decisions = [...state.decisions, card];
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      declaredStatus: null,
      decisions: state.decisions,
    }));
  }

  /** Store cards the agent posted (already validated, images already published). Returns their ids. */
  post(
    chatId: string,
    cards: ReadonlyArray<{ card: DecisionCardInput; images: DecisionImage[]; offer?: string }>,
  ): string[] {
    const state = this.host.chatState.require(chatId);
    const createdAt = this.host.now();
    const restricted = this.host.permissionMode.restrictedNow(chatId);
    const added: StoredDecision[] = cards.map(({ card, images, offer }) => {
      const { images: _paths, items, ...rest } = card;
      return {
        ...rest,
        ...(items
          ? { items: items.map((text) => ({ id: randomUUID(), text, state: 'open' as const })) }
          : {}),
        ...(offer !== undefined ? { offer } : {}),
        id: randomUUID(),
        createdAt,
        ...(images.length > 0 ? { images } : {}),
        ...(restricted ? { restricted: true as const } : {}),
        status: 'open',
      };
    });
    this.commit(chatId, state, [...state.decisions, ...added]);
    this.host.lifecycle.unarchiveForNotify(chatId);
    return added.map((d) => d.id);
  }

  /**
   * A message from a person that answers a card (`chat.input.answers`): checked against the card by the
   * rules every surface asks, then settled. When the message that settled the card comes again, what the agent is owed
   * is the turn stored on the card: the session delivers it, or acknowledges it when the chat holds it already.
   */
  async answer(event: ChatInputEvent): Promise<void> {
    const { chatId, localId, answers } = event;
    if (answers === undefined) throw new Error('answer needs a message that answers a card');
    if (chatInputToSendOptions(event).fromUser !== true) {
      throw new DecisionError('decision_answer_invalid', 'only a person can answer a card');
    }
    const state = this.host.chatState.require(chatId);
    const settled = state.decisions.find((d) => d.id === answers.decisionId);
    if (settled?.answeredBy === localId) {
      if (settled.answer === undefined) this.host.admission.redelivered(chatId, localId);
      else await this.deliverSettled(chatId, settled, settled.answer, { event });
      return;
    }
    const card = this.openCard(state, answers.decisionId);
    const attachments = event.attachments ?? [];
    const result = decisionAnswer(answerable(card), {
      text: event.message,
      ...(answers.picks ? { picks: answers.picks } : {}),
      ...(answers.draft !== undefined ? { draft: answers.draft } : {}),
      ...(answers.form ? { form: answers.form } : {}),
      attached: attachments.length > 0,
    });
    if (!result.ok) throw new DecisionError('decision_answer_invalid', result.problem);
    await this.settle(chatId, card.id, result.action, { event });
  }

  /** The user settled a card from a surface. */
  async settle(
    chatId: string,
    decisionId: string,
    action: DecisionAction,
    via: Via = {},
  ): Promise<void> {
    const state = this.host.chatState.require(chatId);
    const card = this.openCard(state, decisionId);
    const attached = (via.event?.attachments?.length ?? 0) > 0;
    const problem =
      action.draft !== undefined && card.draft === undefined
        ? 'this card has no draft to edit'
        : decisionAnswerProblem(answerable(card), action, attached);
    if (problem !== null) throw new DecisionError('decision_answer_invalid', problem);
    if (card.kind === 'todo' && action.action !== 'dismiss') {
      return this.todo(chatId, state, card, action, via);
    }
    const sends = decisionSendsTurn(card, action, attached);
    const status: DecisionStatus =
      action.action === 'dismiss' ? 'dismissed' : sends ? 'answered' : 'acknowledged';
    const turn = sends ? formatDecisionTurn(card, action) : undefined;
    // Marked before the turn is queued, so a second settle of the same card is refused at once.
    this.mark(chatId, state, decisionId, status, turn, via.event?.localId);
    if (turn === undefined) {
      this.notice(chatId, status as 'dismissed' | 'acknowledged', card.title);
      return;
    }
    await this.deliverSettled(chatId, card, turn, via);
  }

  private async deliverSettled(
    chatId: string,
    card: StoredDecision,
    turn: string,
    via: Via,
  ): Promise<void> {
    try {
      await this.deliver(chatId, card, turn, via);
    } catch (err) {
      // The agent never heard it: the card goes back up rather than reading as answered.
      this.reopen(chatId, card.id);
      throw err;
    }
  }

  /**
   * The user's own reply: a person turn, queued behind a running one like any message, and never an answer to a question
   * the turn is parked on. Handed back to the queue it is the message as it arrived, so it is settled again as it was.
   */
  private deliver(chatId: string, card: StoredDecision, turn: string, via: Via): Promise<void> {
    return this.host.admission.submitInput({
      chatId,
      message: turn,
      localId: via.event?.localId ?? randomUUID(),
      // An agent answered for the person, and the chat is told which.
      ...(via.from
        ? { from: via.from, fromAgent: true, origin: 'machine' as const }
        : { fromUser: true }),
      restricted: card.restricted === true,
      answersCard: true,
      ...(via.event ? { asReceived: via.event } : {}),
      ...(via.event?.attachments?.length ? { attachments: via.event.attachments } : {}),
    });
  }

  /** A tick settles one item and tells the agent at once; a note tells it too and leaves the card open. */
  private async todo(
    chatId: string,
    state: ChatState,
    card: StoredDecision,
    action: DecisionAction,
    via: Via,
  ): Promise<void> {
    const before = state.decisions;
    const left = (items: NonNullable<StoredDecision['items']>) =>
      items.filter((i) => i.state === 'open').length;
    let turn: string;
    if (action.action === 'tick') {
      const item = card.items!.find((i) => i.id === action.item)!;
      const items = card.items!.map((i) => (i === item ? { ...i, state: 'ticked' as const } : i));
      this.commit(chatId, state, this.withItems(state, card.id, items));
      turn = formatTickTurn(card.title, item.text, left(items));
    } else {
      turn = formatTodoReplyTurn(card, action.note!);
    }
    try {
      await this.deliver(chatId, card, turn, via);
    } catch (err) {
      this.commit(chatId, state, before);
      throw err;
    }
  }

  /** The cards with one card's items replaced; the card is settled once no item is left open. */
  private withItems(
    state: ChatState,
    id: string,
    items: NonNullable<StoredDecision['items']>,
  ): StoredDecision[] {
    return state.decisions.map((d) => {
      if (d.id !== id) return d;
      if (items.some((i) => i.state === 'open')) return { ...d, items };
      const status = items.some((i) => i.state === 'ticked') ? 'answered' : 'withdrawn';
      return { ...d, items, status, settledAt: this.host.now() };
    });
  }

  /** The user sent a Pad's changes: the cards asking for a review of that Pad are answered by them. */
  settlePad(chatId: string, padId: string): void {
    const state = this.host.chatState.require(chatId);
    const asked = openDecisions(state).filter(
      (d) => d.kind === 'text' && d.refs?.some((r) => r.pad === padId),
    );
    if (asked.length === 0) return;
    const settledAt = this.host.now();
    this.commit(
      chatId,
      state,
      state.decisions.map((d) =>
        asked.includes(d)
          ? { ...d, status: 'answered', settledAt, answer: 'Sent from the Pad' }
          : d,
      ),
    );
  }

  private reopen(chatId: string, id: string): void {
    const state = this.host.chatState.require(chatId);
    this.commit(
      chatId,
      state,
      state.decisions.map((d) => {
        if (d.id !== id) return d;
        const { settledAt: _t, answer: _a, answeredBy: _b, ...open } = d;
        return { ...open, status: 'open' as const };
      }),
    );
  }

  /** The agent withdraws cards, or single items of a todo card, that no longer apply; returns the ids that were not open. */
  withdraw(chatId: string, ids: readonly string[]): string[] {
    const state = this.host.chatState.require(chatId);
    const notOpen: string[] = [];
    for (const id of ids) {
      const card = state.decisions.find((d) => d.id === id);
      if (card?.status === 'open') {
        this.mark(chatId, state, id, 'withdrawn');
        this.notice(chatId, 'withdrawn', card.title);
        continue;
      }
      const holder = openDecisions(state).find((d) =>
        d.items?.some((i) => i.id === id && i.state === 'open'),
      );
      if (!card && holder) {
        const items = holder.items!.map((i) =>
          i.id === id ? { ...i, state: 'withdrawn' as const } : i,
        );
        this.commit(chatId, state, this.withItems(state, holder.id, items));
        this.notice(chatId, 'withdrawn', holder.items!.find((i) => i.id === id)!.text);
      } else {
        notOpen.push(id);
      }
    }
    return notOpen;
  }

  /** Newest first, for `patch_decisions`. */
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
    answeredBy?: string,
  ): void {
    const settledAt = this.host.now();
    this.commit(
      chatId,
      state,
      state.decisions.map((d) =>
        d.id === id
          ? {
              ...d,
              status,
              settledAt,
              ...(answer !== undefined ? { answer } : {}),
              ...(answeredBy !== undefined ? { answeredBy } : {}),
            }
          : d,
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
