import React from 'react';
import type { AgentEntry } from '@patch/wire';
import { Composer } from '../Composer';
import { AgentRow } from './AgentRow';
import { ChangeNotes } from '../ChangeNotes';
import { DecisionCards } from './DecisionCards';
import { SubscriptionAskCards } from './SubscriptionAskCard';

export function ComposerArea({
  chatId,
  folder,
  agents,
}: {
  chatId: string;
  folder: string | undefined;
  agents: readonly AgentEntry[];
}): React.ReactElement {
  return (
    <>
      <DecisionCards chatId={chatId} />
      <SubscriptionAskCards chatId={chatId} />
      <AgentRow agents={agents} />
      <ChangeNotes lane={chatId} />
      <Composer key={chatId} chatId={chatId} folder={folder} />
    </>
  );
}
