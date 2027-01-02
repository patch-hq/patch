// ChatStatus — what the chat says about itself, between the header and the transcript (spec/15 §
// Chat detail → Status). Only what the user must act on or that is wrong gets a full-width line.
// Everything else is a strip: the goal, counts of background work and of artifacts, and what the chat is
// about; each opens a sheet with all of it in full.

import React, { type ReactElement } from 'react';
import { View } from 'react-native';
import { useChatStore } from '@patch/client';
import { GoalStripButton } from '../../goal/GoalStripButton';
import { BrowserLiveCard } from '../../browser/BrowserLiveCard';
import { AwareLine } from './AwareLine';
import { StatusSheet } from './StatusSheet';
import { StatusStrip } from './StatusStrip';
import type { ChatStatusModel } from './types';
import { useBrowserViewStore } from '../../../stores/browserViewStore';

export function ChatStatus({
  chatId,
  status: { aware, running, about, artifacts, backgroundCount, openArtifact },
}: {
  chatId: string;
  status: ChatStatusModel;
}): ReactElement {
  // What opened the sheet; null while it is closed.
  const [focus, setFocus] = React.useState<string | null>(null);
  const browserOpen = useBrowserViewStore((s) => s.views[chatId] === 'open');
  const empty = about.length === 0 && backgroundCount === 0 && artifacts.length === 0;
  React.useEffect(() => {
    if (empty) setFocus(null);
  }, [empty]);

  const row = useChatStore((s) => s.chats[chatId]);
  const goal = row ? <GoalStripButton row={row} /> : null;

  return (
    <View testID="chat-status">
      {aware.map((item) => (
        <AwareLine key={item.id} item={item} />
      ))}
      {empty && goal === null ? null : (
        <StatusStrip
          goal={goal}
          about={about}
          backgroundCount={backgroundCount}
          artifactCount={artifacts.length}
          onOpen={setFocus}
        />
      )}
      {focus !== null && !empty ? (
        <StatusSheet
          running={running}
          about={about}
          artifacts={artifacts}
          focus={focus}
          onOpenArtifact={openArtifact}
          onClose={() => setFocus(null)}
        />
      ) : null}
      {browserOpen ? <BrowserLiveCard chatId={chatId} /> : null}
    </View>
  );
}
