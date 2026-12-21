// A prompt on the page of the feature it drives: its title, whether it is edited, its text
// clamped to two lines, and a tap into Settings → Prompts, where the one editor lives.

import { usePreference } from '@patch/client';
import React from 'react';
import { Text } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { PROMPT_CATALOGUE, isEdited, notSentTo, promptText } from '@patch/wire';
import type { PromptEntry } from '@patch/wire/settings';
import { typography, useTheme } from '../../../lib/theme';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { Chevron } from '../ui';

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

export function PromptRow({ entry }: { entry: PromptEntry }): React.ReactElement | null {
  const router = useRouter();
  const colors = useTheme();
  const overrides = usePreference((p) => p.promptOverrides);
  const catalogued = PROMPT_CATALOGUE.get(entry.promptId);
  // Settings not loaded yet: the page says so; a row never stands in with the default's state.
  if (overrides === undefined) return null;
  const text = promptText(catalogued, overrides);
  const shown = text === '' && entry.emptyLabel !== undefined ? entry.emptyLabel : text;
  const missing = notSentTo(catalogued);
  return (
    <Row
      testID={`prompt-${entry.promptId}-open`}
      title={entry.title}
      onPress={() => router.push(promptHref(entry.promptId))}
      right={
        <>
          <PromptState id={entry.promptId} edited={isEdited(entry.promptId, overrides)} />
          <Chevron />
        </>
      }
    >
      <Text
        numberOfLines={2}
        testID={`prompt-${entry.promptId}-shown`}
        style={{ ...typography.meta, color: colors.ink3 }}
      >
        {shown}
      </Text>
      {missing.map((name) => (
        <StateChip key={name} tone="warn" testID={`prompt-${entry.promptId}-not-sent`}>
          Not sent to {name}
        </StateChip>
      ))}
    </Row>
  );
}
