import React from 'react';
import { Composer } from '../Composer';
import { DecisionCards } from './DecisionCards';
import { NeedsYouCard } from './NeedsYouCard';
import { SubscriptionAskCards } from './SubscriptionAskCard';

export function ComposerArea({
  chatId,
  folder,
}: {
  chatId: string;
  folder: string | undefined;
}): React.ReactElement {
  return (
    <>
      <NeedsYouCard chatId={chatId} />
      <DecisionCards chatId={chatId} />
      <SubscriptionAskCards chatId={chatId} />
      <Composer key={chatId} chatId={chatId} folder={folder} />
    </>
  );
}
