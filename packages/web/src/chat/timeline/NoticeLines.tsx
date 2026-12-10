import type { JSX } from 'react';
import { type CallReply, type ChatSend } from '@patch/wire';
import { AgentMessageCard, useChatName } from '../../components/AgentMessageCard.js';
import { Phone } from 'lucide-react';

/** Said in a call: an outline phone in the gutter beside the message, not inside it. */
export function CallMark(): JSX.Element {
  return (
    <span className="msg-voice-mark" data-testid="msg-voice" title="Said in a call">
      <Phone size={14} strokeWidth={1.5} aria-label="said in a call" />
    </span>
  );
}

// A `patch_send_to` this chat made: "Sent to <chat>" with the message.
export function SentToCard({
  chatId,
  parentChatId,
  message,
  failed,
  extraTargets,
}: {
  chatId: string;
  parentChatId: string;
  message: string;
  failed?: boolean;
  extraTargets?: readonly { chatId: string; failed: boolean }[];
}): JSX.Element {
  const name = useChatName(chatId, undefined, parentChatId);
  return (
    <AgentMessageCard
      direction="sent"
      name={name}
      chatId={chatId}
      parentChatId={parentChatId}
      text={message}
      {...(failed ? { status: 'Not sent' } : {})}
      {...(extraTargets ? { extraTargets } : {})}
    />
  );
}

// Another chat's answer to what a call sent it.
export function CallReplyCard({ reply }: { reply: CallReply }): JSX.Element {
  return reply.chatId === null ? (
    <CallReplyCardBody reply={reply} name={reply.title} />
  ) : (
    <CallReplyNamed reply={reply} chatId={reply.chatId} />
  );
}

function CallReplyNamed({ reply, chatId }: { reply: CallReply; chatId: string }): JSX.Element {
  const name = useChatName(chatId, reply.title);
  return <CallReplyCardBody reply={reply} name={name} chatId={chatId} />;
}

function CallReplyCardBody({
  reply,
  name,
  chatId,
}: {
  reply: CallReply;
  name: string;
  chatId?: string;
}): JSX.Element {
  return (
    <AgentMessageCard
      direction="from"
      name={name}
      {...(chatId ? { chatId } : {})}
      text={reply.text}
      {...(reply.failed ? { status: 'Failed' } : {})}
      testid="call-reply"
    />
  );
}

// Another chat's `patch_send_to` that landed here, tagged with its sender.
export function FromChatCard({ send }: { send: ChatSend }): JSX.Element {
  const name = useChatName(send.chatId, send.title);
  return <AgentMessageCard direction="from" name={name} chatId={send.chatId} text={send.message} />;
}

/** A voice turn's `[voice … • …] ` tag is plumbing, not part of what was said. */
export function stripVoiceTag(content: string): string {
  return content.replace(/^\[voice[^\]]*\]\s*/, '');
}
