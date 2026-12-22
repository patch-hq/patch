import React from 'react';
import { Composer } from '../Composer';
import { DecisionCards } from './DecisionCards';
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
      <DecisionCards chatId={chatId} />
      <SubscriptionAskCards chatId={chatId} />
      <Composer key={chatId} chatId={chatId} folder={folder} />
    </>
  );
}
