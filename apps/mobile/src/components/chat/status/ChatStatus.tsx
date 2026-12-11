// ChatStatus — what the chat says about itself, between the header and the transcript (spec/15 §
// Chat detail → Status). Only what the user must act on or that is wrong gets a full-width line.
// Everything else is one slim line of icons; tapping it opens a sheet with all of it in full.
// An ordinary chat renders nothing.

import React, { type ReactElement } from 'react';
import { View } from 'react-native';
import { useBrowserHandoffStore } from '../../../stores/browserHandoffStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ChatRow } from '../../../stores/types';
import { BrowserLiveCard } from '../../browser/BrowserLiveCard';
import { AwareLine } from './AwareLine';
import { StatusLine } from './StatusLine';
import { StatusSheet } from './StatusSheet';
import { useChatStatus } from './useChatStatus';

export function ChatStatus({
  chatId,
  row,
  onReviewPending,
}: {
  chatId: string;
  row: ChatRow | undefined;
  /** Takes the user to the pending permission or question card. */
  onReviewPending: () => void;
}): ReactElement {
  const { aware, running, about } = useChatStatus(chatId, row, onReviewPending);
  const [open, setOpen] = React.useState(false);
  const browserOpen = useBrowserHandoffStore((s) => s.views[chatId] === 'open');
  // "Add tasks" and "Set goal…" in the ⋯ menu open the sheet on that row.
  const summoned = useUiStore((s) =>
    s.taskAddChatId === chatId ? 'tasks' : s.goalEditChatId === chatId ? 'goal' : null,
  );
  React.useEffect(() => {
    if (summoned !== null) setOpen(true);
  }, [summoned]);
  const runningCount = running.filter((i) => i.ended !== true).length;
  const empty = runningCount + about.length === 0;
  React.useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);

  const close = (): void => {
    setOpen(false);
    useUiStore.getState().setTaskAddChatId(null);
    useUiStore.getState().setGoalEditChatId(null);
  };

  return (
    <View testID="chat-status">
      {aware.map((item) => (
        <AwareLine key={item.id} item={item} />
      ))}
      {empty ? null : (
        <StatusLine runningCount={runningCount} about={about} onPress={() => setOpen(true)} />
      )}
      {open && !empty ? (
        <StatusSheet running={running} about={about} initialExpanded={summoned} onClose={close} />
      ) : null}
      {browserOpen ? <BrowserLiveCard chatId={chatId} /> : null}
    </View>
  );
}
