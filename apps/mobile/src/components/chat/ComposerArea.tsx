import React from 'react';
import type { AgentEntry } from '@patch/wire';
import { Composer } from '../Composer';
import { AgentRow } from './AgentRow';
import { DecisionCards } from './DecisionCards';
import { NeedsYouCard } from './NeedsYouCard';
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
      <NeedsYouCard chatId={chatId} />
      <DecisionCards chatId={chatId} />
      <SubscriptionAskCards chatId={chatId} />
      <AgentRow agents={agents} />
      <Composer key={chatId} chatId={chatId} folder={folder} />
    </>
  );
}
