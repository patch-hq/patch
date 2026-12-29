// A decision card in the Inbox (spec/14 § Inbox): the same body and answers as the dock, headed by its chat's name.
// The Inbox has no composer, so the card carries its own text field; an answer goes the way the composer's goes.

import type { JSX } from 'react';
import { useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import {
  answerPlaceholder,
  decisionAnswer,
  type DecisionAction,
  type DecisionView,
} from '@patch/wire';
import { formOf, sendDecisionAnswer, useDeckStore } from '@patch/client';
import { DecisionAnswers, type AnswerActions } from './DecisionAnswers.js';
import { DecisionBody, useDraftText } from './DecisionBody.js';
import { acceptingOffer, settleCard } from './decisionActions.js';

const NO_PICKS: readonly string[] = [];

export function InboxDecision({
  chatId,
  chatName,
  card,
  when,
  onOpenChat,
}: {
  chatId: string;
  chatName: string;
  card: DecisionView;
  when: string;
  onOpenChat(): void;
}): JSX.Element {
  const [text, setText] = useState('');
  const [ticking, setTicking] = useState<ReadonlySet<string>>(new Set());
  const deck = useDeckStore((s) => s.decks[chatId]);
  const picks = deck?.picks[card.id] ?? NO_PICKS;
  const form = formOf(deck, card);
  const draft = useDraftText(chatId, card);
  const edited = draft !== card.draft?.text ? draft : undefined;
  const typed = (chosen: readonly string[]): Parameters<typeof decisionAnswer>[1] => ({
    text,
    picks: chosen,
    ...(edited !== undefined ? { draft: edited } : {}),
    ...(form !== undefined ? { form } : {}),
  });
  const mine = decisionAnswer(card, typed(picks));
  const blocked =
    card.draft !== undefined && (draft ?? '').trim() === '' ? 'The draft is empty.' : null;

  const settle = (action: DecisionAction): void => void settleCard(chatId, card, action);
  const send = async (chosen: readonly string[]): Promise<void> => {
    const result = decisionAnswer(card, typed(chosen));
    if (!result.ok || !(await acceptingOffer(card, result.action))) return;
    if ((await sendDecisionAnswer(chatId, card, typed(chosen))) !== null) setText('');
  };
  const actions: AnswerActions = {
    settle,
    answer: (chosen) => void send(chosen ?? picks),
  };

  return (
    <div className="dc-card inbox-card" data-testid="decision-card" data-kind={card.kind}>
      <header className="inbox-card-head">
        <h2 className="inbox-title" data-testid="inbox-title">
          {chatName}
        </h2>
        <span className="inbox-when">{when}</span>
        <button
          type="button"
          className="icon-btn"
          data-testid="decision-dismiss"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => settle({ action: 'dismiss' })}
        >
          <X size={16} aria-hidden />
        </button>
        <button
          type="button"
          className="icon-btn"
          data-testid="inbox-open"
          aria-label="Open chat"
          title="Open chat"
          onClick={onOpenChat}
        >
          <ArrowUpRight size={16} aria-hidden />
        </button>
      </header>
      <DecisionBody
        chatId={chatId}
        card={card}
        ticking={ticking}
        onTick={(item) => {
          setTicking((t) => new Set(t).add(item));
          void settleCard(chatId, card, { action: 'tick', item }).then((ok) => {
            if (!ok) setTicking((t) => new Set([...t].filter((i) => i !== item)));
          });
        }}
      />
      <DecisionAnswers
        chatId={chatId}
        card={card}
        words={text.trim() !== ''}
        blocked={blocked}
        actions={actions}
      />
      <div className="dc-note-row">
        <textarea
          className="dc-note"
          rows={1}
          data-testid="decision-note"
          aria-label={answerPlaceholder(card.kind)}
          placeholder={answerPlaceholder(card.kind)}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="button"
          className="dc-send"
          data-testid="decision-send-note"
          disabled={!mine.ok || blocked !== null}
          onClick={() => void send(picks)}
        >
          Send
        </button>
      </div>
      {text.trim() !== '' && !mine.ok ? (
        <p className="dc-error" role="status">
          {mine.problem}
        </p>
      ) : null}
    </div>
  );
}
