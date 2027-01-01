import React from 'react';
import { isLogged } from '@patch/wire/rows';
import { Text, View } from 'react-native';
import { type ChatEventEntry, type DeliveryState } from '@patch/client';
import { copyableText } from '../../../lib/messageText';
import { editSource, editTurn, retrySource, retryTurn } from '../../../lib/turnForks';
import { fonts, radii, space, useTheme } from '../../../lib/theme';
import { ChatMarkdown } from '../../ChatMarkdown';
import { SkillChipChatContext } from '../../SkillChip';
import { useSkillFiles } from '../../../lib/useSkillFiles';
import { linkChipTokens, useChatStore } from '@patch/client';
import { Composer } from '../../Composer';
import { MessageLongPress, type QueuedActions } from '../../MessageActions';
import { MessageAttachments } from './MessageAttachments';

const NO_SKILLS: ReadonlySet<string> = new Set();

/** The words of one message: the user's in a tinted bubble, the assistant's as plain text at full width. */
export function MessageBody({
  chatId,
  entry,
  isUser,
  delivery,
  folder,
  branchPoint,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  queued,
  queueLabel,
}: {
  chatId: string;
  entry: ChatEventEntry;
  isUser: boolean;
  delivery: DeliveryState | null;
  folder: string | undefined;
  /** Whether an edit or a side thread here would fork. */
  branchPoint: { edit: boolean; side: boolean } | undefined;
  /** The text in this queued message's open editor. */
  queuedDraft: string | undefined;
  onQueuedDraft: ((localId: string, text: string | null) => void) | undefined;
  onEditQueued: ((entry: ChatEventEntry, text: string) => void) | undefined;
  /** A queued message's Send now / Edit / Remove, offered on long-press. */
  queued?: QueuedActions | undefined;
  /** When a queued message goes in, e.g. "Queued" (its chip text), for a screen reader. */
  queueLabel?: string | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const hasText = (entry.content ?? '').length > 0;
  const logged = isLogged(entry) ? entry : undefined;
  // A voice reply's words not yet said: muted, after the words that were heard.
  const unspoken = entry.voice && !isUser && entry.unspoken ? entry.unspoken : undefined;
  const phase = delivery?.phase;
  const opacity = entry.queued
    ? 0.85
    : phase === 'waiting'
      ? 0.62
      : phase === 'sending' || phase === 'uploading' || entry.transcribing
        ? 0.72
        : 1;
  const editing = queuedDraft !== undefined && entry.localId !== undefined;
  return (
    <MessageLongPress
      target={{
        text: copyableText(entry),
        messageAt: entry.messageAt,
        // A side thread forks a settled message: a localId is an optimistic echo with no fork point.
        sideThread: logged && branchPoint?.side === true ? { chatId, seq: logged.seq } : undefined,
        // Retry runs a sent turn again where it is.
        retry:
          logged && !entry.queued && retrySource(chatId, logged) !== null
            ? () => retryTurn(chatId, logged)
            : undefined,
        edit:
          logged &&
          !entry.queued &&
          branchPoint?.edit === true &&
          editSource(chatId, logged) !== null
            ? (next) => editTurn(chatId, logged.seq, next)
            : undefined,
        readKey: !isUser && logged && hasText ? `${chatId}:${logged.seq}` : undefined,
        queued,
      }}
      // A tap on a queued message opens it for editing in place.
      {...(entry.queued && entry.localId !== undefined && onQueuedDraft && queuedDraft === undefined
        ? { onPress: () => onQueuedDraft(entry.localId!, entry.content ?? '') }
        : {})}
      {...(queueLabel !== undefined ? { hint: queueLabel } : {})}
      testID={isUser ? 'message-body-user' : 'message-body-assistant'}
      style={{
        backgroundColor: isUser ? colors.accentTint : undefined,
        paddingHorizontal: isUser ? space.lg : 0,
        paddingVertical: isUser ? space.md : space.xs,
        borderRadius: isUser ? radii.lg : 0,
        // A queued message is drawn with a dashed edge: still waiting, not yet in the transcript.
        ...(entry.queued
          ? { borderWidth: 1, borderStyle: 'dashed' as const, borderColor: colors.accentSoft }
          : {}),
        flexShrink: 1,
        flexGrow: isUser ? 0 : 1,
        opacity,
      }}
    >
      {editing ? (
        <View style={{ minWidth: 280 }}>
          <Composer
            chatId={chatId}
            {...(folder !== undefined ? { folder } : {})}
            edit={{
              initial: queuedDraft,
              onChange: (t) => onQueuedDraft?.(entry.localId!, t),
              onSave: (t) => onEditQueued?.(entry, t),
              onCancel: () => onQueuedDraft?.(entry.localId!, null),
            }}
          />
        </View>
      ) : unspoken !== undefined ? (
        <Text
          testID="message-unspoken"
          selectable={false}
          style={{ color: colors.ink, fontFamily: fonts.body, fontSize: 16, lineHeight: 24 }}
        >
          {entry.content ?? ''}
          <Text style={{ color: colors.inkFaint }}>{unspoken}</Text>
        </Text>
      ) : hasText ? (
        /* v8 ignore next */
        isUser ? (
          <UserMarkdown chatId={chatId} content={entry.content ?? ''} color={colors.ink} />
        ) : (
          <ChatMarkdown
            content={entry.content ?? ''}
            color={colors.ink}
            selectable={false}
            streaming={entry.streaming === true}
          />
        )
      ) : null}
      <MessageAttachments chatId={chatId} entry={entry} />
    </MessageLongPress>
  );
}

/**
 * A sent message's words, with each skill and file it names drawn as a chip (spec/15 § Skill chips in
 * sent messages). The skills list is only asked for when the text has a `/word` in it at all.
 */
function UserMarkdown({
  chatId,
  content,
  color,
}: {
  chatId: string;
  content: string;
  color: string;
}): React.ReactElement {
  const mayNameSkill = /(^|\s)\/[A-Za-z]/.test(content);
  const folder = useChatStore((s) => s.chats[chatId]?.folder ?? '');
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const { files } = useSkillFiles(mayNameSkill ? hostId : '', folder);
  return (
    <SkillChipChatContext.Provider value={chatId}>
      <ChatMarkdown
        content={linkChipTokens(content, files?.names ?? NO_SKILLS)}
        color={color}
        selectable={false}
      />
    </SkillChipChatContext.Provider>
  );
}
