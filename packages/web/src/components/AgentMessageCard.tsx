// AgentMessageCard — a message this chat exchanged with another agent, drawn
// as one card in the transcript: "Sent to <chat>" for what this chat sent
// (`patch_send_to`, a voice call's hand-off to the chat's agent) and
// "From <chat>" for what came back (a tagged `patch_send_to` delivery, a side
// thread's send-back, the agent's answer to a hand-off). The two directions
// share one shape so a conversation between chats reads as one.
//
// The other chat's name is the link that opens it. When the other side is not
// a chat this surface can open (the chat's own agent, a side thread) the name
// is plain text.

import type { JSX, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { Markdown } from './Markdown.js';
import { OpenableButton } from './OpenableLink.js';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';

export type AgentMessageDirection = 'sent' | 'from';

export function AgentMessageCard({
  direction,
  name,
  chatId,
  text,
  status,
  testid,
  extraTargets,
  parentChatId,
}: {
  direction: AgentMessageDirection;
  /** Who is on the other side: a chat's name, "agent", a side thread's name. */
  name: string;
  /** The other chat, when it is one the card can open. */
  chatId?: string;
  text: string;
  /** A short state beside the label ("Waiting"), when the exchange is open. */
  status?: string;
  testid?: string;
  /** The same message went to these chats too: one card names them all. */
  extraTargets?: readonly { chatId: string; failed?: boolean }[];
  /** The chat this card sits in, so a `patch_agent` child it names can be called by its label. */
  parentChatId?: string;
}): JSX.Element {
  const many = extraTargets !== undefined && extraTargets.length > 0;
  return (
    <div
      className={`agent-msg agent-msg-${direction}`}
      data-testid={testid ?? `agent-msg-${direction}`}
      data-direction={direction}
      {...(chatId ? { 'data-chat-id': chatId } : {})}
    >
      <div className="agent-msg-head">
        <span className="agent-msg-label">
          {many
            ? `Sent to ${extraTargets.length + 1} agents:`
            : direction === 'sent'
              ? 'Sent to'
              : 'From'}
        </span>
        {chatId ? (
          <ChatLink chatId={chatId}>{name}</ChatLink>
        ) : (
          <span className="agent-msg-name">{name}</span>
        )}
        {many
          ? extraTargets.map((t) => (
              <span key={t.chatId} className="agent-msg-target" data-testid="agent-msg-target">
                <ExtraTarget
                  chatId={t.chatId}
                  failed={t.failed === true}
                  parentChatId={parentChatId}
                />
              </span>
            ))
          : null}
        {status ? (
          <span className="agent-msg-status" data-testid="agent-msg-status">
            {status}
          </span>
        ) : null}
      </div>
      <div className="agent-msg-text content md" data-testid="agent-msg-text">
        <Markdown content={text} />
      </div>
    </div>
  );
}

function ExtraTarget({
  chatId,
  failed,
  parentChatId,
}: {
  chatId: string;
  failed: boolean;
  parentChatId?: string;
}): JSX.Element {
  const name = useChatName(chatId, undefined, parentChatId);
  return (
    <>
      <ChatLink chatId={chatId}>{name}</ChatLink>
      {failed ? <span className="agent-msg-status">Not sent</span> : null}
    </>
  );
}

function ChatLink({ chatId, children }: { chatId: string; children: ReactNode }): JSX.Element {
  const navigate = useNavigate();
  return (
    <OpenableButton
      opens={{ kind: 'chat', chatId }}
      className="agent-msg-name agent-msg-link"
      data-testid="agent-msg-link"
      title="Open chat"
      onOpen={() => navigate(`/chats/${chatId}`)}
    >
      {children}
      <ArrowUpRight size={13} aria-hidden />
    </OpenableButton>
  );
}

// Names of chats the roster leaves out (archived, hidden, snoozed), by id.
const fetchedNames = new Map<string, string>();

/**
 * The name to show for another chat: its current name when this surface knows
 * it, else the name it carried when the message was sent, else the name the
 * server has for it (the roster leaves out archived and hidden chats). Until
 * that lands, or if the chat is gone, the id — never a generic label.
 */
export function useChatName(
  chatId: string,
  carried?: string | null,
  parentChatId?: string,
): string {
  const live = useChatStore((s) => s.chats[chatId]?.name ?? null);
  // A `patch_agent` child is not in the roster: the parent chat knows it by the
  // label it was started with (its own card shows the same name).
  const agentLabel = useChatStore((s) =>
    parentChatId
      ? (s.running[parentChatId]?.items.find((i) => i.id === chatId)?.label ?? null)
      : null,
  );
  const known = live ?? agentLabel ?? carried ?? fetchedNames.get(chatId) ?? null;
  const [, bump] = useState(0);
  useEffect(() => {
    if (known !== null) return;
    let cancelled = false;
    void api
      .getChat(chatId)
      .then((c) => {
        if (typeof c?.name === 'string' && c.name.length > 0) {
          fetchedNames.set(chatId, c.name);
          if (!cancelled) bump((n) => n + 1);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [chatId, known]);
  return known ?? chatId;
}
