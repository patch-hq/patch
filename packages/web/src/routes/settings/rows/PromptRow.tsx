// A prompt on the page of the feature it drives: title, whether it is edited,
// two lines of it and the link into Settings → Prompts, where it is edited.

import { usePreference } from '@patch/client';
import type { JSX } from 'react';
import { PROMPT_CATALOGUE, isEdited, notSentTo, promptText } from '@patch/wire';
import type { PromptEntry } from '@patch/wire/settings';
import { OpenableLink } from '../../../components/OpenableLink.js';
import { Chip } from '../ui.js';

export function PromptRow({ entry }: { entry: PromptEntry }): JSX.Element {
  const { promptId: id } = entry;
  const overrides = usePreference((p) => p.promptOverrides);
  // An unknown id throws, so a typo cannot read as "no prompt".
  const catalogued = PROMPT_CATALOGUE.get(id);
  const edited = isEdited(id, overrides);
  const text = promptText(catalogued, overrides);
  const shown = text === '' && entry.emptyLabel !== undefined ? entry.emptyLabel : text;
  const missing = notSentTo(catalogued);
  return (
    <div className="set-row" data-testid={`prompt-${id}`}>
      <div className="set-row-head">
        <div className="set-row-text">
          <span className="set-row-title prompts-title">
            <span>{entry.title}</span>
            <Chip state={edited ? 'on' : undefined} testid={`prompt-${id}-state`}>
              {edited ? 'Edited' : 'Default'}
            </Chip>
            {missing.map((name) => (
              <span key={name}>
                {' '}
                <Chip state="wait" testid={`prompt-${id}-not-sent`}>
                  Not sent to {name}
                </Chip>
              </span>
            ))}
          </span>
          <span className="set-sub set-preview prompts-mono" data-testid={`prompt-${id}-shown`}>
            {shown}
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
