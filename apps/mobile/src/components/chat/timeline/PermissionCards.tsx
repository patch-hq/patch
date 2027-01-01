import React from 'react';
import { requestCard } from '@patch/wire';
import { askedOf, type ChatEventEntry } from '@patch/client';
import { QuestionPermission } from './QuestionPermission';

/** A permission entry in the transcript. A question is answered here; a request waits in the dock, not here. */
export function PermissionItem({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement | null {
  return requestCard(askedOf(entry)) === 'question' ? (
    <QuestionPermission chatId={chatId} entry={entry} />
  ) : null;
}
