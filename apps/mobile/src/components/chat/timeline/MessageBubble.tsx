import React from 'react';
import { Phone } from 'lucide-react-native';
import { View } from 'react-native';
import { type CreditPause, creditPause, isHostAway, queueChip } from '@patch/wire';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { space, useTheme } from '../../../lib/theme';
import { MessageBody } from './MessageBody';
import { MessageFooter } from './MessageFooter';
import { QueuedTools } from './QueuedTools';

/** One message: a user's turn is a bubble, the assistant's reply plain text at full width. */
export function MessageBubble({
  chatId,
  entry,
  branchPoint,
  queuePos,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
}: {
  chatId: string;
  entry: ChatEventEntry;
  branchPoint?: { edit: boolean; side: boolean } | undefined;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number | undefined;
  queuedDraft?: string | undefined;
  onQueuedDraft?: ((localId: string, text: string | null) => void) | undefined;
  onEditQueued?: ((entry: ChatEventEntry, text: string) => void) | undefined;
}): React.ReactElement {
  const hostOnline = !useChatStore((s) => isHostAway(s.chats[chatId]?.chatStatus));
  const model = useChatStore((s) => s.chats[chatId]?.model ?? undefined);
  const folder = useChatStore((s) => s.chats[chatId]?.folder ?? undefined);
  const pauseKey = useChatStore((s) => {
    const p = entry.queued ? creditPause(s.chats[chatId]) : null;
    return p === null ? undefined : JSON.stringify(p);
  });
  const pause = React.useMemo(
    () => (pauseKey === undefined ? null : (JSON.parse(pauseKey) as CreditPause)),
    [pauseKey],
  );
  const chip = queueChip({ position: queuePos ?? 1, delivery: entry.delivery, pause });
  const isUser = (entry.role ?? 'assistant') === 'user';
  return (
    <View
      testID={isUser ? 'message-user' : 'message-assistant'}
      style={{
        alignSelf: isUser ? 'flex-end' : 'stretch',
        maxWidth: isUser ? '85%' : '100%',
        marginBottom: space.sm,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs }}>
        {entry.queued && queuePos !== undefined ? (
          <QueuedTools
            chatId={chatId}
            entry={entry}
            model={model}
            label={chip.text}
            hint={chip.title}
            editing={queuedDraft !== undefined}
            onEdit={onQueuedDraft}
          />
        ) : null}
        {entry.voice && !isUser ? <CallMark /> : null}
        <MessageBody
          chatId={chatId}
          entry={entry}
          isUser={isUser}
          hostOnline={hostOnline}
          folder={folder}
          branchPoint={branchPoint}
          queuedDraft={queuedDraft}
          onQueuedDraft={onQueuedDraft}
          onEditQueued={onEditQueued}
        />
        {entry.voice && isUser ? <CallMark /> : null}
      </View>
      <MessageFooter chatId={chatId} entry={entry} hostOnline={hostOnline} />
    </View>
  );
}

function CallMark(): React.ReactElement {
  const colors = useTheme();
  return (
    <View testID="msg-voice" accessibilityLabel="said in a call" style={{ opacity: 0.7 }}>
      <Phone size={14} color={colors.ink3} strokeWidth={1.5} />
    </View>
  );
}
