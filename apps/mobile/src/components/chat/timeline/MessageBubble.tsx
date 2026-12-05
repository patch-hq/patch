import React from 'react';
import { Clock, Phone, X } from 'lucide-react-native';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { ChatMarkdown } from '../../ChatMarkdown';
import { Composer } from '../../Composer';
import { ContextDisclosure } from '../../ContextDisclosure';
import { MessageAttachments } from './MessageAttachments';
import { MessageLongPress } from '../../MessageActions';
import { Pressable, Text, View } from 'react-native';
import { SideThreadMarkers } from './SideThreadMarkers';
import { copyableText } from '../../../lib/messageText';
import { deliveryTracker } from '../../../lib/deliveryTracker';
import {
  discardUpload,
  editSource,
  editTurn,
  retrySource,
  retryTurn,
  retryUpload,
} from '../../../lib/sendQueue';
import {
  type CreditPause,
  QUEUE_PROMOTE_LABEL,
  QUEUE_REMOVE_LABEL,
  WAITING_BUBBLE_TEXT,
  creditPause,
  isHostAwayStatus,
  modelHasCapability,
  queueChip,
} from '@patch/wire';
import { promoteMessage, unqueueMessage } from '../../../lib/queuedActions';
import { fonts, radii, space, textMin, useTheme } from '../../../lib/theme';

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
  /** spec/04 § Forking — whether an edit or a side thread here would fork. */
  branchPoint?: { edit: boolean; side: boolean } | undefined;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number | undefined;
  /** spec/04 § Edit — the text in this queued message's open editor. */
  queuedDraft?: string | undefined;
  onQueuedDraft?: ((localId: string, text: string | null) => void) | undefined;
  onEditQueued?: ((entry: ChatEventEntry, text: string) => void) | undefined;
}): React.ReactElement {
  const colors = useTheme();
  // Waiting, not sending, when the server says this chat's host is away (spec/05 § Chat status).
  const hostOnline = !useChatStore((s) => isHostAwayStatus(s.chats[chatId]?.chatStatus));
  // Sources the `/` skill menu in an open queued-message editor.
  const chatModel = useChatStore((s) => s.chats[chatId]?.model);
  const chatFolder = useChatStore((s) => s.chats[chatId]?.folder);
  // spec/04 ## Message queueing — a queued entry on a chat out of credit says so.
  const pauseKey = useChatStore((s) => {
    const p = entry.queued ? creditPause(s.chats[chatId]) : null;
    return p === null ? undefined : JSON.stringify(p);
  });
  const pause = React.useMemo(
    () => (pauseKey === undefined ? null : (JSON.parse(pauseKey) as CreditPause)),
    [pauseKey],
  );
  const chip = queueChip({ position: queuePos ?? 1, delivery: entry.delivery, pause });
  const role = entry.role ?? 'assistant';
  // spec/15 § Chat detail — only the user's turn is a bubble; the assistant's reply is plain text at full width.
  const isUser = role === 'user';
  const fg = colors.ink;
  const hasText = (entry.content ?? '').length > 0;
  // A voice reply's words not yet said: muted, after the words that were heard.
  const unspoken = entry.voice && !isUser && entry.unspoken ? entry.unspoken : undefined;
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
        {/* Said in a call: the phone mark beside the message (spec/15 § Chat detail). */}
        {entry.voice && !isUser ? <CallMark /> : null}
        <MessageLongPress
          text={copyableText(entry)}
          messageAt={entry.messageAt}
          // Side thread: a settled message only (a localId is an optimistic echo with no fork point), and only
          // where the provider declares branchAtTurn and the entry gives the fork a provider id (spec/04 § Side threads).
          {...(entry.localId === undefined && branchPoint?.side === true
            ? { sideThread: { chatId, seq: entry.seq } }
            : {})}
          // Retry: a settled turn re-runs its user message (an assistant
          // reply re-runs the one it answered). Offered only when that
          // message is text-only — attachments would be dropped.
          {...(entry.localId === undefined && !entry.queued && retrySource(chatId, entry) !== null
            ? { retry: () => retryTurn(chatId, entry) }
            : {})}
          // Edit: a settled text-only user message is replaced by a fork carrying the new text; offered only where
          // the provider declares editAtMessage and an earlier entry gives the fork a provider id (spec/04 § Forking).
          {...(entry.localId === undefined &&
          !entry.queued &&
          branchPoint?.edit === true &&
          editSource(chatId, entry) !== null
            ? { edit: (next: string) => editTurn(chatId, entry.seq, next) }
            : {})}
          // spec/04 ## Message queueing § Edit — a tap on a queued message
          // opens it for editing in place.
          {...(entry.queued &&
          entry.localId !== undefined &&
          onQueuedDraft &&
          queuedDraft === undefined
            ? { onPress: () => onQueuedDraft(entry.localId!, entry.content ?? '') }
            : {})}
          // Read aloud: a settled assistant reply with text.
          {...(!isUser && entry.localId === undefined && hasText
            ? { readKey: `${chatId}:${entry.seq}` }
            : {})}
          testID={isUser ? 'message-body-user' : 'message-body-assistant'}
          style={{
            backgroundColor: isUser ? colors.accentTint : undefined,
            borderWidth: isUser ? 1 : 0,
            borderColor: isUser ? colors.accentSoft : undefined,
            ...(isUser && entry.deliveryPending && !entry.queued && !hostOnline
              ? { borderStyle: 'dashed' as const }
              : {}),
            paddingHorizontal: isUser ? space.lg : 0,
            paddingVertical: isUser ? space.md : space.xs,
            borderRadius: isUser ? radii.lg : 0,
            borderBottomRightRadius: isUser ? space.xs : 0,
            flexShrink: 1,
            flexGrow: isUser ? 0 : 1,
            opacity:
              entry.deliveryPending && !entry.queued && !hostOnline
                ? 0.62
                : entry.deliveryPending || entry.upload
                  ? 0.72
                  : 1,
          }}
        >
          {queuedDraft !== undefined && entry.localId !== undefined ? (
            <View style={{ minWidth: 280 }}>
              <Composer
                chatId={chatId}
                {...(chatFolder !== undefined ? { folder: chatFolder } : {})}
                edit={{
                  initial: queuedDraft,
                  onChange: (t) => onQueuedDraft?.(entry.localId!, t),
                  onSave: (t) => onEditQueued?.(entry, t),
                  onCancel: () => onQueuedDraft?.(entry.localId!, null),
                }}
              />
            </View>
          ) : null}
          {unspoken !== undefined && queuedDraft === undefined ? (
            <Text
              testID="message-unspoken"
              selectable={false}
              style={{ color: fg, fontFamily: fonts.body, fontSize: 16, lineHeight: 24 }}
            >
              {entry.content ?? ''}
              <Text style={{ color: colors.inkFaint }}>{unspoken}</Text>
            </Text>
          ) : hasText && queuedDraft === undefined ? (
            /* v8 ignore next */
            <ChatMarkdown content={entry.content ?? ''} color={fg} selectable={false} />
          ) : null}
          {/* Inline attachments (spec/15 § Composer); a turn sent from this phone draws its local copies. */}
          {entry.localAttachments && entry.localAttachments.length > 0 ? (
            <MessageAttachments
              chatId={chatId}
              attachments={entry.localAttachments}
              refs={entry.attachments}
              onGreen={false}
            />
          ) : entry.attachments && entry.attachments.length > 0 ? (
            <MessageAttachments chatId={chatId} attachments={entry.attachments} onGreen={false} />
          ) : null}
        </MessageLongPress>
        {entry.voice && isUser ? <CallMark /> : null}
      </View>
      {entry.localId === undefined ? <SideThreadMarkers chatId={chatId} seq={entry.seq} /> : null}
      {/* spec/04 ## Message queueing — when a parked turn goes in, with promote (↑: stop the running turn so
            the queue drains now) and remove (×). */}
      {entry.queued && queuePos !== undefined ? (
        <View
          testID="queued-tools"
          style={{
            alignSelf: 'flex-end',
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.md,
            marginTop: 2,
          }}
        >
          <Text
            testID="queued-badge"
            accessibilityLabel={`${chip.text}. ${chip.title}`}
            style={{
              color: chip.tone === 'stuck' ? colors.red : colors.ink3,
              fontSize: textMin,
            }}
          >
            {chip.text}
          </Text>
          {entry.localId && modelHasCapability(chatModel, 'interrupt') ? (
            <Pressable
              testID="queued-promote"
              accessibilityRole="button"
              accessibilityLabel={QUEUE_PROMOTE_LABEL}
              onPress={() => promoteMessage(chatId, entry.localId!)}
              hitSlop={10}
            >
              <Text style={{ color: colors.ink2, fontSize: textMin }}>{QUEUE_PROMOTE_LABEL}</Text>
            </Pressable>
          ) : null}
          {entry.localId ? (
            <Pressable
              testID="queued-remove"
              accessibilityRole="button"
              accessibilityLabel={QUEUE_REMOVE_LABEL}
              onPress={() => unqueueMessage(chatId, entry.localId!)}
              hitSlop={10}
            >
              <X size={16} color={colors.ink3} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {/* spec/12 § Guaranteed input delivery — an outgoing turn's state: upload progress, then a retry for a
            failed delivery or the pending line. Never a silent spinner. */}
      {entry.upload && entry.localId ? (
        entry.upload.failed ? (
          <View
            style={{
              alignSelf: 'flex-end',
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.sm,
              marginTop: 2,
            }}
          >
            <Text testID="upload-status" style={{ color: colors.red, fontSize: textMin }}>
              Not uploaded
            </Text>
            <Pressable
              testID="upload-retry"
              accessibilityRole="button"
              accessibilityLabel="Retry upload"
              onPress={() => retryUpload(chatId, entry.localId!)}
              hitSlop={8}
            >
              <Text style={{ color: colors.red, fontSize: textMin, fontWeight: '600' }}>Retry</Text>
            </Pressable>
            <Pressable
              testID="upload-discard"
              accessibilityRole="button"
              accessibilityLabel="Discard message"
              onPress={() => discardUpload(chatId, entry.localId!)}
              hitSlop={8}
            >
              <X size={14} color={colors.red} />
            </Pressable>
          </View>
        ) : (
          <Text
            testID="upload-status"
            style={{ alignSelf: 'flex-end', marginTop: 2, color: colors.ink3, fontSize: textMin }}
          >
            {`Uploading ${entry.upload.done}/${entry.upload.total}`}
          </Text>
        )
      ) : entry.deliveryFailed && entry.localId ? (
        <Pressable
          testID="delivery-retry"
          accessibilityRole="button"
          accessibilityLabel="Not delivered — tap to retry"
          onPress={() => deliveryTracker.retry(chatId, entry.localId!)}
          style={{ alignSelf: 'flex-end', marginTop: 2 }}
        >
          <Text style={{ color: colors.red, fontSize: textMin }}>Not delivered — tap to retry</Text>
        </Pressable>
      ) : entry.deliveryPending ? (
        <View
          style={{
            alignSelf: 'flex-end',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            marginTop: 2,
          }}
        >
          <View testID="delivery-pending-icon">
            <Clock size={textMin} color={colors.ink3} />
          </View>
          <Text testID="delivery-pending" style={{ color: colors.ink3, fontSize: textMin }}>
            {hostOnline ? 'Sending…' : WAITING_BUBBLE_TEXT}
          </Text>
        </View>
      ) : null}
      {/* LEGACY records only: notes that rode on the message before they were their own entries. */}
      {entry.systemContext && entry.systemContext.length > 0 ? (
        <View testID="system-context-group" style={{ marginTop: space.xs }}>
          {entry.systemContext.map((item, i) => (
            <ContextDisclosure
              key={i}
              testID="system-context"
              summary={item.label}
              text={item.text}
            />
          ))}
        </View>
      ) : null}
      {/* spec/20-hooks.md § On the user's message — hooks that advised on
            (or failed to check) this send, collapsed under its bubble. */}
      {entry.hookAdvise && entry.hookAdvise.length > 0 ? (
        <View testID="hook-advise-group" style={{ marginTop: space.xs }}>
          {entry.hookAdvise.map((a) => (
            <ContextDisclosure
              key={a.hookId}
              testID="hook-advise"
              summary={a.hookName}
              text={a.analysis ?? ''}
            />
          ))}
        </View>
      ) : null}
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
