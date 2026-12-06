import type { JSX } from 'react';
import { Fragment, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { type GoalAppealNotice, type GoalOutcomeNotice, errorCopy } from '@patch/wire';
import { systemMessageSummary } from '../../lib/systemMessageSummary';
import { draftLinkedChat, linkedChatError } from '../../lib/linkedChat.js';
import { type AgentReturn, type CallReply, type ChatSend } from '@patch/wire';
import { AgentMessageCard, useChatName } from '../../components/AgentMessageCard.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { Markdown } from '../../components/Markdown.js';
import { Phone } from 'lucide-react';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';

// spec/14 § Context compression — the compaction boundary as one quiet line.
// The summary text is the host's (spec/02 § Context compression), so every
// surface words it the same way; expanding shows the exact figures behind it.
// Counts the SDK never reported are absent from both, never shown as zero.
export function CompactionLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const c = entry.compaction!;
  const rows: [string, string][] = [
    ['Trigger', c.trigger === 'auto' ? 'Automatic' : 'Manual'],
    ['Before', `${c.preTokens.toLocaleString('en-GB')} tokens`],
  ];
  if (c.postTokens !== undefined) {
    rows.push(['After', `${c.postTokens.toLocaleString('en-GB')} tokens`]);
  }
  if (c.durationMs !== undefined) rows.push(['Took', `${(c.durationMs / 1000).toFixed(1)}s`]);
  return (
    <ToolDisclosure
      testid="compaction"
      variant="compaction"
      summary={entry.content ?? ''}
      detail={
        <dl className="compaction-figures">
          {rows.map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>
      }
    />
  );
}

// spec/04 § Resume — the chat's provider session is gone. The record stays
// readable and the next message starts a session that knows nothing of it;
// Start a linked chat drafts a new chat whose first message carries the
// context over, visibly, as a provider switch does. Offered only while the
// chat has not already been continued.
export function SessionGoneLine({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const navigate = useNavigate();
  const pushError = useUiStore((s) => s.pushError);
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = useState(false);
  return (
    <div className="mode-change" data-testid="session-gone">
      <span className="mode-change-label">
        {entry.content ?? ''}
        {continued ? null : (
          <>
            {' '}
            <button
              type="button"
              className="turn-error-action"
              data-testid="session-gone-linked-chat"
              disabled={drafting}
              onClick={() => {
                setDrafting(true);
                draftLinkedChat(chatId).then(
                  (path) => navigate(path),
                  (err: unknown) => {
                    setDrafting(false);
                    pushError(errorCopy.title('linkedChatFailed'), {
                      detail: linkedChatError(err),
                    });
                  },
                );
              }}
            >
              Start a linked chat
            </button>
          </>
        )}
      </span>
    </div>
  );
}

// The quiet row left behind when a chat was continued in a linked fresh chat.
export function HandoffLinkLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  return (
    <div className="mode-change" data-testid="handoff-link">
      <Link className="mode-change-label" to={`/chats/${entry.linkedChatId ?? ''}`}>
        {entry.content ?? ''}
      </Link>
    </div>
  );
}

// spec/14 § Main chat panel — where the permission mode changed, as one rule
// across the stream. There is nothing behind it to expand: the line IS the
// whole fact, and the mode is named with the agent's own word for it, the same
// as every control that offers the choice.
/** Said in a call: an outline phone in the gutter beside the message, not inside it. */
export function CallMark(): JSX.Element {
  return (
    <span className="msg-voice-mark" data-testid="msg-voice" title="Said in a call">
      <Phone size={14} strokeWidth={1.5} aria-label="said in a call" />
    </span>
  );
}

// spec/02 § Per-turn process — words Claude Code put in the agent's mouth. The
// placeholder it writes on resuming a turn that got no reply is named for what
// it means; anything else it injects is shown as itself.
const RESUME_PLACEHOLDER = 'No response requested.';

export function SyntheticNoticeLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const text = entry.content ?? '';
  const quoted = `Claude Code inserted “${text}”`;
  return (
    <div className="synthetic-notice" data-testid="synthetic-notice">
      {text === RESUME_PLACEHOLDER ? (
        <>
          <span className="synthetic-notice-source">› Turn interrupted</span>
          <span>{quoted}</span>
        </>
      ) : (
        <span className="synthetic-notice-source">› {quoted}</span>
      )}
    </div>
  );
}

export function PermissionModeLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  return (
    <div className="mode-change" data-testid="permission-mode-change">
      <span className="mode-change-label">{entry.content ?? ''}</span>
    </div>
  );
}

// spec/14 § Automations, spec/08 § Action — the trigger prompt/payload that
// spawned this job-linked chat, as one quiet furniture line (same treatment
// as `CompactionLine`) instead of a full user bubble, so a raw webhook
// payload or mustached prompt never reads as if the user typed it. Expanding
// shows the exact text the job service sent.
export function JobTriggerLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const summary = systemMessageSummary(
    entry.content ?? '',
    entry.origin === 'machine' ? 'machine' : 'job',
  );
  return (
    <ToolDisclosure
      testid="job-trigger"
      variant="trigger"
      summary={summary}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}

// A background agent's result: muted one-liner naming the agent, expanding to
// its reply. `data-agent-id` ties it to the spawn row (same id as its ack).
export function AgentReturnLine({ agentReturn }: { agentReturn: AgentReturn }): JSX.Element {
  return (
    <div data-agent-id={agentReturn.id}>
      <ToolDisclosure
        testid="agent-return"
        variant="trigger"
        summary={`Agent returned: ${agentReturn.title}`}
        detail={
          <>
            <button
              type="button"
              data-testid="agent-return-jump"
              onClick={() =>
                document
                  .querySelector(`[data-agent-spawn-id="${agentReturn.id}"]`)
                  ?.scrollIntoView({ block: 'center' })
              }
            >
              Show agent
            </button>
            <div className="content md">
              <Markdown content={agentReturn.reply} />
            </div>
          </>
        }
      />
    </div>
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
  extraTargets?: { chatId: string; failed: boolean }[];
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

// spec/07 § Send to chat — another chat's answer to what a call sent it.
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

// spec/20-hooks.md § On the agent's response, spec/14 § Agent-response
// hooks — a `block` resubmit, named by the hook(s) that forced it; expanding
// shows the exact text (the hook's own analysis/suggestion) the agent
// received, since that IS this turn's content.
export function HookTriggerLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const hooks = entry.hookTrigger?.hooks ?? [];
  const names = hooks.map((h) => h.hookName).join(', ');
  return (
    <ToolDisclosure
      testid="hook-trigger"
      variant="trigger"
      summary={names.length > 0 ? `Hook blocked — ${names}` : 'Hook blocked'}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}

// spec/04 § Goals — a `not_met` resubmit, the SAME collapsed-furniture
// treatment as a hook's `block` (it is one, functionally): the summary names
// the full reason; expanding shows the exact text, since that IS this
// turn's content (the evaluator's reason, verbatim).
export function GoalTriggerLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const reason = entry.goalTrigger?.reason ?? '';
  return (
    <ToolDisclosure
      testid="goal-trigger"
      variant="trigger"
      summary={reason.length > 0 ? `Goal not met — ${reason}` : 'Goal not met'}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}

// spec/04 § Goals — a goal resolving met/impossible: no turn to attach to (the
// host never resubmits either of these), so this is the plain system-role
// row's own render, collapsed the same way as every other quiet furniture
// line, expanding to the evaluator's full final reason.
export function GoalOutcomeLine({ outcome }: { outcome: GoalOutcomeNotice }): JSX.Element {
  const label = outcome.outcome === 'met' ? 'Goal met' : 'Goal impossible';
  return (
    <ToolDisclosure
      testid="goal-outcome"
      variant="trigger"
      summary={label}
      detail={<code>{outcome.reason}</code>}
    />
  );
}

// The agent disputing a goal ruling, and the judge's answer: quiet rows that
// expand to the argument or the judge's reason.
export function GoalAppealLine({ appeal }: { appeal: GoalAppealNotice }): JSX.Element {
  const label =
    appeal.result === 'appealed'
      ? 'Goal ruling appealed'
      : appeal.result === 'accepted'
        ? 'Appeal accepted'
        : 'Appeal rejected';
  return (
    <ToolDisclosure
      testid="goal-appeal"
      variant="trigger"
      summary={label}
      detail={<code>{appeal.reason}</code>}
    />
  );
}
