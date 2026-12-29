import React from 'react';
import { Phone } from 'lucide-react-native';
import { View } from 'react-native';
import {
  type CreditPause,
  creditPause,
  modelHasCapability,
  parseDecisionTurn,
  queueChip,
} from '@patch/wire';
import {
  type ChatEventEntry,
  type DeliveryState,
  deliveryIdOf,
  useChatStore,
  useDeliveryState,
  useTurnText,
} from '@patch/client';
import { space, useTheme } from '../../../lib/theme';
import { MessageBody } from './MessageBody';
import { DecisionRecordCard } from './DecisionRecordCard';
import { MessageAttachments } from './MessageAttachments';
import { MessageFooter } from './MessageFooter';
import type { QueuedActions } from '../../MessageActions';
import { canSendNow, promoteMessage, unqueueMessage } from '@patch/client';

/**
 * One message: a user's turn is a bubble, the assistant's reply plain text at full width. Only a turn this
 * phone sent and the log has not taken (or the server holds) follows the outbox; the others do not subscribe to it.
 */
export function MessageBubble(
  props: Omit<React.ComponentProps<typeof MessageBubbleBody>, 'delivery' | 'deliveryId'>,
): React.ReactElement {
  const { entry, chatId } = props;
  const deliveryId = deliveryIdOf(entry);
  return deliveryId !== undefined ? (
    <TrackedBubble {...props} deliveryId={deliveryId} chatId={chatId} />
  ) : (
    <MessageBubbleBody {...props} delivery={null} />
  );
}

function TrackedBubble({
  deliveryId,
  ...props
}: Omit<React.ComponentProps<typeof MessageBubbleBody>, 'delivery' | 'deliveryId'> & {
  deliveryId: string;
}): React.ReactElement {
  return (
    <MessageBubbleBody
      {...props}
      deliveryId={deliveryId}
      delivery={useDeliveryState(props.chatId, deliveryId)}
    />
  );
}

function MessageBubbleBody({
  chatId,
  entry,
  branchPoint,
  queuePos,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  delivery,
  deliveryId,
}: {
  chatId: string;
  entry: ChatEventEntry;
  branchPoint?: { edit: boolean; side: boolean } | undefined;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number | undefined;
  queuedDraft?: string | undefined;
  onQueuedDraft?: ((localId: string, text: string | null) => void) | undefined;
  onEditQueued?: ((entry: ChatEventEntry, text: string) => void) | undefined;
  delivery: DeliveryState | null;
  /** The id the delivery line belongs to: the message's own, or the retry pending on it. */
  deliveryId?: string | undefined;
}): React.ReactElement {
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
  // A message held for an away host is said once, by its delivery line; the chip keeps what only it says.
  const heldDelivery = entry.delivery?.reason === 'host_away' ? undefined : entry.delivery;
  const chip = queueChip({ position: queuePos ?? 1, delivery: heldDelivery, pause });
  const isUser = (entry.role ?? 'assistant') === 'user';
  const localId = entry.localId;
  const turnText = useTurnText(chatId, entry);
  const record = isUser ? parseDecisionTurn(turnText) : null;
  const queued: QueuedActions | undefined =
    entry.queued && queuePos !== undefined && localId !== undefined
      ? {
          promote:
            modelHasCapability(model, 'interrupt') && canSendNow(entry, delivery)
              ? () => promoteMessage(chatId, localId)
              : undefined,
          edit:
            onQueuedDraft && queuedDraft === undefined
              ? () => onQueuedDraft(localId, entry.content ?? '')
              : undefined,
          remove: () => unqueueMessage(chatId, localId),
        }
      : undefined;
  if (record !== null)
    return (
      <View>
        <DecisionRecordCard record={record} turnText={turnText} queued={entry.queued === true} />
        <MessageAttachments chatId={chatId} entry={entry} />
        <MessageFooter chatId={chatId} entry={entry} delivery={delivery} deliveryId={deliveryId} />
      </View>
    );
  return (
    <View
      testID={isUser ? 'message-user' : 'message-assistant'}
      style={{
        alignSelf: isUser ? 'flex-end' : 'stretch',
        maxWidth: isUser ? '85%' : '100%',
        marginBottom: space.sm,
      }}
    >
      <View
        testID="message-row"
        style={{
          alignSelf: isUser ? 'flex-end' : 'stretch',
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
        }}
      >
        {entry.voice && !isUser ? <CallMark /> : null}
        <MessageBody
          chatId={chatId}
          entry={entry.answers ? { ...entry, content: turnText } : entry}
          isUser={isUser}
          delivery={delivery}
          folder={folder}
          branchPoint={branchPoint}
          queuedDraft={queuedDraft}
          onQueuedDraft={onQueuedDraft}
          onEditQueued={onEditQueued}
          queued={queued}
          queueLabel={queued !== undefined ? chip.text : undefined}
        />
        {entry.voice && isUser ? <CallMark /> : null}
      </View>
      <MessageFooter chatId={chatId} entry={entry} delivery={delivery} deliveryId={deliveryId} />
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
