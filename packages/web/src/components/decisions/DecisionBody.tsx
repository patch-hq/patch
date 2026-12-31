// A card's content: the question, what the user needs to decide it, and the draft they may edit (spec/14 § Decision cards).
// The dock shows it above its answers and the Inbox shows it under a chat's name.

import type { JSX } from 'react';
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { imagePreview, useDeckStore, useGallery } from '@patch/client';
import type { DecisionView } from '@patch/wire';
import { PreviewViewer } from '../preview/PreviewViewer.js';
import { Markdown } from '../Markdown.js';
import { ServerFile } from '../ServerFile.js';
import { TodoItems } from '../TodoItems.js';
import { DecisionRefs } from './DecisionRefs.js';
import { FormQuestions } from './FormQuestions.js';

/** The draft as the user has it now: edited, or as posted. */
export function useDraftText(chatId: string, card: DecisionView): string | undefined {
  const edited = useDeckStore((s) => s.decks[chatId]?.drafts[card.id]);
  return edited ?? card.draft?.text;
}

function Draft({ chatId, card }: { chatId: string; card: DecisionView }): JSX.Element | null {
  const text = useDraftText(chatId, card);
  const edited = text !== card.draft?.text;
  const [editing, setEditing] = useState(edited);
  if (card.draft === undefined || text === undefined) return null;
  return (
    <div className={`dc-draft${editing ? ' editing' : ''}`} data-testid="decision-draft">
      <div className="dc-draft-head">
        <span>{card.draft.label}</span>
        {edited ? (
          <span className="dc-edited" data-testid="decision-draft-edited">
            Edited
          </span>
        ) : null}
        {editing ? null : (
          <button
            type="button"
            className="icon-btn dc-icon"
            aria-label="Edit draft"
            title="Edit"
            data-testid="decision-draft-edit"
            onClick={() => setEditing(true)}
          >
            <Pencil size={14} aria-hidden />
          </button>
        )}
      </div>
      {editing ? (
        <textarea
          className="dc-draft-input"
          data-testid="decision-draft-input"
          aria-label={card.draft.label}
          autoFocus
          value={text}
          onChange={(e) => useDeckStore.getState().setDraft(chatId, card.id, e.target.value)}
        />
      ) : (
        <div className="dc-draft-text">{text}</div>
      )}
    </div>
  );
}

function Images({ images }: { images: NonNullable<DecisionView['images']> }): JSX.Element {
  const { gallery, show } = useGallery();
  return (
    <>
      <div className="dc-images">
        {images.map((img, i) => (
          <button
            key={img.url}
            type="button"
            className="dc-thumb"
            data-testid="decision-image"
            aria-label={`Open image ${i + 1}: ${img.name}`}
            onClick={() =>
              show(
                images.map((each) => imagePreview(each.url, each.name)),
                img.url,
              )
            }
          >
            <ServerFile address={img.url}>{(src) => <img src={src} alt={img.name} />}</ServerFile>
          </button>
        ))}
      </div>
      {gallery ? <PreviewViewer gallery={gallery} /> : null}
    </>
  );
}

export function DecisionBody({
  chatId,
  card,
  ticking,
  onTick,
}: {
  chatId: string;
  card: DecisionView;
  /** Items ticked here that the host has not yet confirmed. */
  ticking: ReadonlySet<string>;
  onTick(item: string): void;
}): JSX.Element {
  return (
    <div className="dc-body">
      <h3 className="dc-title" data-testid="decision-title">
        {card.title}
      </h3>
      {card.context ? (
        <div className="dc-context" data-testid="decision-context">
          <Markdown content={card.context} />
        </div>
      ) : null}
      {card.images?.length ? <Images images={card.images} /> : null}
      {card.refs ? <DecisionRefs chatId={chatId} refs={card.refs} /> : null}
      {card.items ? <TodoItems items={card.items} ticking={ticking} onTick={onTick} /> : null}
      {card.questions ? <FormQuestions chatId={chatId} card={card} /> : null}
      <Draft chatId={chatId} card={card} />
    </div>
  );
}
