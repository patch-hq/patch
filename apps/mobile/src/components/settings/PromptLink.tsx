// A prompt on the page of the feature it drives: its title, whether it is edited, a one-line
// preview, and a tap into Settings → Prompts, where the one editor lives.

import React from 'react';
import { type Href, useRouter } from 'expo-router';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { isEdited, promptText } from '../../lib/prompts';
import { useSettingsStore } from '../../stores/settingsStore';
import { Row } from '../ui/Row';
import { StateChip } from '../ui/StateChip';
import { Chevron } from './ui';

/** The Prompts page opened at one prompt. */
export const promptHref = (id: string): Href =>
  ({ pathname: '/settings/[page]', params: { page: 'prompts', prompt: id } }) as Href;

/** The edited / default word a prompt carries wherever it is listed. */
export function PromptState({ id, edited }: { id: string; edited: boolean }): React.ReactElement {
  return (
    <StateChip tone={edited ? 'ok' : 'quiet'} testID={`prompt-${id}-state`}>
      {edited ? 'Edited' : 'Default'}
    </StateChip>
  );
}

export function PromptLink({
  id,
  title,
  emptyLabel,
}: {
  /** The catalogue id: an unknown one throws, so a typo cannot read as "no prompt". */
  id: string;
  title: string;
  /** Shown in place of empty text, so a blank default still says what it means. */
  emptyLabel?: string;
}): React.ReactElement | null {
  const router = useRouter();
  const overrides = useSettingsStore((s) => s.data?.preferences.promptOverrides);
  const entry = PROMPT_CATALOGUE.get(id);
  // Settings not loaded yet: the section says so; a row never stands in with the default's state.
  if (overrides === undefined) return null;
  const text = promptText(entry, overrides);
  const preview = (text === '' && emptyLabel !== undefined ? emptyLabel : text).split('\n')[0];
  return (
    <Row
      testID={`prompt-${id}-open`}
      title={title}
      subtitle={preview}
      subtitleTestID={`prompt-${id}-shown`}
      onPress={() => router.push(promptHref(id))}
      right={
        <>
          <PromptState id={id} edited={isEdited(id, overrides)} />
          <Chevron />
        </>
      }
    />
  );
}
