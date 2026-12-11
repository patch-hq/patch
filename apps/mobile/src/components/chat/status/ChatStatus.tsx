// ChatStatus — what the chat says about itself, between the header and the transcript (spec/15 §
// Chat detail → Status). Only what the user must act on or that is wrong gets a full-width line.
// Everything else is a strip of labelled chips; a chip opens its item, or a sheet with all of it in full.
// An ordinary chat renders nothing.

import React, { type ReactElement } from 'react';
import { View } from 'react-native';
import { useBrowserHandoffStore } from '../../../stores/browserHandoffStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ChatRow } from '../../../stores/types';
import { BrowserLiveCard } from '../../browser/BrowserLiveCard';
import { AwareLine } from './AwareLine';
import { StatusSheet } from './StatusSheet';
import { StatusStrip } from './StatusStrip';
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
  const { aware, running, about, artifacts, chips, overflow, openArtifact } = useChatStatus(
    chatId,
    row,
    onReviewPending,
  );
  // The kind of the chip that opened the sheet; null while it is closed.
  const [focus, setFocus] = React.useState<string | null>(null);
  const browserOpen = useBrowserHandoffStore((s) => s.views[chatId] === 'open');
  // "Add tasks" and "Set goal…" in the ⋯ menu open the sheet on that row.
  const summoned = useUiStore((s) =>
    s.taskAddChatId === chatId ? 'tasks' : s.goalEditChatId === chatId ? 'goal' : null,
  );
  React.useEffect(() => {
    if (summoned !== null) setFocus(summoned);
  }, [summoned]);
  const empty = chips.length === 0;
  React.useEffect(() => {
    if (empty) setFocus(null);
  }, [empty]);

  const close = (): void => {
    setFocus(null);
    useUiStore.getState().setTaskAddChatId(null);
    useUiStore.getState().setGoalEditChatId(null);
  };

  return (
    <View testID="chat-status">
      {aware.map((item) => (
        <AwareLine key={item.id} item={item} />
      ))}
      {empty ? null : <StatusStrip chips={chips} overflow={overflow} onOpen={setFocus} />}
      {focus !== null && !empty ? (
        <StatusSheet
          running={running}
          about={about}
          artifacts={artifacts}
          focus={focus}
          onOpenArtifact={openArtifact}
          onClose={close}
        />
      ) : null}
      {browserOpen ? <BrowserLiveCard chatId={chatId} /> : null}
    </View>
  );
}
