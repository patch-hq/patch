import React from 'react';
import { Composer } from '../Composer';

export function ComposerArea({
  chatId,
  folder,
}: {
  chatId: string;
  folder: string | undefined;
}): React.ReactElement {
  return <Composer key={chatId} chatId={chatId} folder={folder} />;
}
