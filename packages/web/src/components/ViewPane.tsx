// ViewPane — a lasting view open in a pane (spec/14 § Views). The template
// ("review-list") draws the agent's data document: each item with Yes / No and a
// note. The agent changes the document while the pane is open and it updates in
// place; the user's marks are saved as they are made and go to the agent when
// Send is pressed.

import { NotSentChanges } from '../chat/timeline/DeliveryStatus.js';
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { useMutation } from '@tanstack/react-query';
import { MessageSquare, Trash2 } from 'lucide-react';
import { api } from '../api/rest.js';
import { submitChange, useChatStore, useLinkDown, type ViewMark } from '@patch/client';
import { useView } from '../lib/views.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { errorCopy } from '@patch/wire';
import { openRef } from '../lib/open.js';

export function ViewPane({ viewId }: { viewId: string }): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const linkDown = useLinkDown();
  const { view, error, waiting } = useView(viewId);
  const chatName = useChatStore((s) => (view ? s.chats[view.chatId]?.name : undefined));

  const mark = (b: { itemId: string; verdict?: 'yes' | 'no' | null; note?: string }): void =>
    void submitChange('view.mark', { id: viewId, ...b });
  const send = (): void => void submitChange('view.send', { id: viewId });
  const del = useMutation({
    mutationFn: () => api.deleteView(viewId),
    onSuccess: () =>
      useLayoutStore.getState().closeWhere((ref) => ref.kind === 'view' && ref.viewId === viewId),
    onError: (e) => pushError(errorCopy.failed('delete'), { detail: e as Error }),
  });

  if (!view && linkDown) {
    return (
      <div className="view-pane" data-testid="view-pane">
        <p className="view-error">Opens when you're back online</p>
      </div>
    );
  }
  if (!view && error !== null) {
    return (
      <div className="view-pane" data-testid="view-pane">
        <p className="view-error" data-testid="view-error">
          View unavailable: {error}
        </p>
      </div>
    );
  }
  if (!view) return <div className="view-pane" data-testid="view-pane" />;

  const unsent = view.unsent + waiting.marks;

  return (
    <div className="view-pane" data-testid="view-pane">
      <NotSentChanges lane={viewId} />
      <header className="view-head">
        <div>
          <h2 className="view-title" data-testid="view-title">
            {view.title}
          </h2>
          {chatName ? (
            <button
              type="button"
              className="view-chat"
              onClick={() => openRef({ kind: 'chat', chatId: view.chatId }, 'open')}
            >
              <MessageSquare size={12} aria-hidden /> {chatName}
            </button>
          ) : null}
        </div>
        <div className="view-actions">
          <button
            type="button"
            className="view-send"
            data-testid="view-send"
            disabled={unsent === 0 || waiting.send}
            onClick={send}
          >
            {waiting.send
              ? "Sends when you're back online"
              : unsent === 0
                ? 'Nothing to send'
                : `Send ${unsent} to agent`}
          </button>
          <button
            type="button"
            className="icon-btn view-icon-btn"
            aria-label="Delete view"
            title="Delete view"
            onClick={() => {
              if (window.confirm(`Delete "${view.title}"?`)) del.mutate();
            }}
          >
            <Trash2 size={14} aria-hidden />
          </button>
        </div>
      </header>
      {view.data.heading ? <p className="view-heading">{view.data.heading}</p> : null}
      <ul className="view-items" data-testid="view-items">
        {view.data.items.map((item) => (
          <ReviewItem
            key={item.id}
            item={item}
            mark={view.marks[item.id]}
            onVerdict={(verdict) => mark({ itemId: item.id, verdict })}
            onNote={(note) => mark({ itemId: item.id, note })}
          />
        ))}
      </ul>
      <footer className="view-foot">rev {view.rev}</footer>
    </div>
  );
}

function ReviewItem({
  item,
  mark,
  onVerdict,
  onNote,
}: {
  item: { id: string; title: string; detail?: string };
  mark: ViewMark | undefined;
  onVerdict: (v: 'yes' | 'no' | null) => void;
  onNote: (note: string) => void;
}): JSX.Element {
  const saved = mark?.note ?? '';
  const [draft, setDraft] = useState(saved);
  const [editing, setEditing] = useState(false);
  // Follow a note changed elsewhere, but never overwrite what is being typed.
  useEffect(() => {
    if (!editing) setDraft(saved);
  }, [saved, editing]);
  const verdict = mark?.verdict ?? null;
  return (
    <li className="view-item" data-testid="view-item" data-item-id={item.id}>
      <div className="view-item-text">
        <div className="view-item-title">{item.title}</div>
        {item.detail ? <div className="view-item-detail">{item.detail}</div> : null}
      </div>
      <div className="view-item-marks">
        <button
          type="button"
          className={`view-verdict${verdict === 'yes' ? ' is-yes' : ''}`}
          aria-pressed={verdict === 'yes'}
          data-testid="view-yes"
          onClick={() => onVerdict(verdict === 'yes' ? null : 'yes')}
        >
          Yes
        </button>
        <button
          type="button"
          className={`view-verdict${verdict === 'no' ? ' is-no' : ''}`}
          aria-pressed={verdict === 'no'}
          data-testid="view-no"
          onClick={() => onVerdict(verdict === 'no' ? null : 'no')}
        >
          No
        </button>
      </div>
      <textarea
        className="view-note"
        data-testid="view-note"
        rows={1}
        placeholder="Note"
        value={draft}
        onFocus={() => setEditing(true)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (draft !== saved) onNote(draft);
        }}
      />
    </li>
  );
}
