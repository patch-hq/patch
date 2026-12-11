// One prompt in Settings: a one-line preview of the text in force and an Edit
// button that opens the editor in place. Every prompt lives on the page for the
// feature it drives.

import { useState } from 'react';
import type { JSX } from 'react';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutLabel } from '../../lib/shortcuts.js';

export function PromptRow({
  id,
  title,
  sub,
  defaultText,
  current,
  onSave,
  onDefault,
  allowEmpty = false,
  emptyLabel,
}: {
  id: string;
  title: string;
  sub?: string;
  /** What Patch sends when nothing is customised. */
  defaultText: string;
  /** The text in force; equal to `defaultText` while on the default. */
  current: string;
  onSave: (text: string) => Promise<boolean>;
  onDefault: () => Promise<boolean>;
  /** Saving empty text is meaningful here (it turns the thing off). */
  allowEmpty?: boolean;
  /** Shown in place of empty text, so a blank default still says what it means. */
  emptyLabel?: string;
}): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const close = (done: Promise<boolean>): void => void done.then((ok) => ok && setDraft(null));
  const save = (): void => {
    if (draft !== null) close(onSave(draft));
  };
  const preview = (current === '' && emptyLabel !== undefined ? emptyLabel : current).split(
    '\n',
  )[0];

  return (
    <div className={`set-row${draft === null ? '' : ' stack'}`} data-testid={`prompt-${id}`}>
      <div className="set-row-head">
        <div className="set-row-text">
          <span className="set-row-title">{title}</span>
          {sub !== undefined ? <span className="set-sub">{sub}</span> : null}
          {draft === null ? (
            <span className="set-sub set-preview" data-testid={`prompt-${id}-shown`}>
              {preview}
            </span>
          ) : null}
        </div>
        {draft === null ? (
          <button
            type="button"
            className="set-btn"
            data-testid={`prompt-${id}-edit`}
            onClick={() => setDraft(current)}
          >
            Edit
          </button>
        ) : null}
      </div>
      {draft !== null ? (
        <>
          <textarea
            aria-label={title}
            data-testid={`prompt-${id}-text`}
            value={draft}
            rows={10}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (!isSubmitChord(e)) return;
              e.preventDefault();
              save();
            }}
          />
          <div className="set-actions">
            {current !== defaultText ? (
              <button
                type="button"
                className="set-btn ghost"
                data-testid={`prompt-${id}-reset`}
                onClick={() => close(onDefault())}
              >
                Reset to default
              </button>
            ) : null}
            <span className="set-spacer" />
            <button
              type="button"
              className="set-btn ghost"
              data-testid={`prompt-${id}-cancel`}
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="set-btn primary"
              data-testid={`prompt-${id}-save`}
              title={shortcutLabel('⌘↵')}
              disabled={(!allowEmpty && draft.trim() === '') || draft === current}
              onClick={save}
            >
              Save
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
