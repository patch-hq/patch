import React from 'react';
import { requestCard } from '@patch/wire';
import { askedOf, type ChatEventEntry } from '@patch/client';
import { QuestionPermission } from './QuestionPermission';
import { RequestRecordCard } from './RequestRecordCard';

/** A permission entry in the transcript: a question is answered here; a request waits in the dock and, once settled, is a record. */
export function PermissionItem({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement | null {
  return requestCard(askedOf(entry)) === 'question' ? (
    <QuestionPermission chatId={chatId} entry={entry} />
  ) : (
    <RequestRecordCard chatId={chatId} entry={entry} />
  );
}
