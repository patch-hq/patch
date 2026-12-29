import React from 'react';
import { type ChatEventEntry, changeNow, useChatStore } from '@patch/client';
import { sendQuestionActivity } from '../../../lib/questionActivity';
import { QuestionCard } from '../../QuestionCard';
import { answerInputFocusedRef } from '../shared';

/** An `AskUserQuestion` request: the agent asking the user to choose, answered through `approve_with_edits`. */
export function QuestionPermission({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  return (
    <QuestionCard
      chatId={chatId}
      entry={entry}
      onInputFocusChange={(focused) => {
        answerInputFocusedRef.current = focused;
      }}
      // Through the delivery tracker, not a bare send: an answer given right after foregrounding from a push
      // is likely mid-reconnect, and the tracker redelivers until it sees the host's echo.
      onAnswer={(requestId, answers) => {
        changeNow('chat.answer', {
          type: 'chat.permission_response',
          chatId,
          requestId,
          approve: true,
          decision: 'approve_with_edits',
          editedNewString: JSON.stringify(answers),
        });
        useChatStore.getState().resolvePermission(chatId, requestId, 'approve', answers);
      }}
      onCancel={(requestId) => {
        changeNow('chat.answer', {
          type: 'chat.permission_response',
          chatId,
          requestId,
          approve: false,
        });
        useChatStore.getState().resolvePermission(chatId, requestId, 'deny');
      }}
      onActivity={() => sendQuestionActivity(chatId)}
    />
  );
}
