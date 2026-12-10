import React from 'react';
import { Composer } from '../Composer';
import { NeedsYouCard } from './NeedsYouCard';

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
      <Composer key={chatId} chatId={chatId} folder={folder} />
    </>
  );
}
