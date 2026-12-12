// A prompt on the page of the feature it drives: its title, whether it is edited, a one-line preview
// and a link into Settings → Prompts, where the one editor lives.

import type { JSX } from 'react';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { OpenableLink } from '../../components/OpenableLink.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { isEdited, promptText } from '../../lib/prompts.js';
import { Chip } from './ui.js';

export function PromptLink({
  id,
  title,
  sub,
  emptyLabel,
}: {
  /** The catalogue id: an unknown one throws, so a typo cannot read as "no prompt". */
  id: string;
  title: string;
  sub?: string;
  /** Shown in place of empty text, so a blank default still says what it means. */
  emptyLabel?: string;
}): JSX.Element {
  const overrides = usePreferencesStore((s) => s.preferences.promptOverrides);
  const entry = PROMPT_CATALOGUE.get(id);
  const text = promptText(entry, overrides);
  const edited = isEdited(id, overrides);
  const preview = (text === '' && emptyLabel !== undefined ? emptyLabel : text).split('\n')[0];
  return (
    <div className="set-row" data-testid={`prompt-${id}`}>
      <div className="set-row-head">
        <div className="set-row-text">
          <span className="set-row-title prompts-title">
            <span>{title}</span>
            <Chip state={edited ? 'on' : undefined} testid={`prompt-${id}-state`}>
              {edited ? 'Edited' : 'Default'}
            </Chip>
          </span>
          {sub !== undefined ? <span className="set-sub">{sub}</span> : null}
          <span className="set-sub set-preview prompts-mono" data-testid={`prompt-${id}-shown`}>
            {preview}
          </span>
        </div>
        <OpenableLink
          className="btn"
          opens={{ kind: 'settings', page: 'prompts', prompt: id }}
          data-testid={`prompt-${id}-open`}
        >
          Open in Prompts
        </OpenableLink>
      </div>
    </div>
  );
}
