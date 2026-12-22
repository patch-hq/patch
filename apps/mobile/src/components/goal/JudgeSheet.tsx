import React from 'react';
import { Sheet } from '../ui/Sheet';
import { SheetHeader } from '../ui/SheetHeader';
import { DelegateTranscript } from '../DelegateTranscript';

/** A goal's judge chat, read-only. Like any subagent it is not a chat of its own, so it is read through the chat it judges. */
export function JudgeSheet({
  chatId,
  judgeChatId,
  onClose,
}: {
  chatId: string;
  judgeChatId: string;
  onClose: () => void;
}): React.ReactElement {
  return (
    <Sheet testID="goal-judge-sheet" onClose={onClose}>
      <SheetHeader title="Judge" />
      <DelegateTranscript chatId={chatId} delegateId={judgeChatId} />
    </Sheet>
  );
}
