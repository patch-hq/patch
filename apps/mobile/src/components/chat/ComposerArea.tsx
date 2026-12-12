import React from 'react';
import { Composer } from '../Composer';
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
      <SubscriptionAskCards chatId={chatId} />
      <Composer key={chatId} chatId={chatId} folder={folder} />
    </>
  );
}
