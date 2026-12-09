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
import { Phone, Target } from 'lucide-react';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';
import { approvalWord } from '../../lib/approvalModes.js';

// The compaction boundary as one quiet line.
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

// The chat's provider session is gone.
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

// Where the permission mode changed, as one rule across the stream.
/** Said in a call: an outline phone in the gutter beside the message, not inside it. */
export function CallMark(): JSX.Element {
  return (
    <span className="msg-voice-mark" data-testid="msg-voice" title="Said in a call">
      <Phone size={14} strokeWidth={1.5} aria-label="said in a call" />
    </span>
  );
}

// Words Claude Code put in the agent's mouth.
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
  // Named as the composer's approval control names it, not by the SDK's raw
  // value (`acceptEdits`), so the line and the control agree.
  const label =
    entry.permissionMode != null
      ? `Approval mode → ${approvalWord(entry.permissionMode)}` +
        (entry.permissionModeChangeAutomatic === true ? ' (set by Claude Code)' : '')
      : (entry.content ?? '');
  return (
    <div className="mode-change" data-testid="permission-mode-change">
      <span className="mode-change-label">{label}</span>
    </div>
  );
}

// The trigger prompt/payload that spawned this job-linked chat.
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

// A background agent's result: muted one-liner naming the agent, expanding to its reply.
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

// A `block` resubmit, named by the hook(s) that forced it.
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

// A `not_met` resubmit, the SAME collapsed-furniture treatment as a hook's `block` (it is one, functionally).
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

// A goal resolving met/impossible: no turn to attach to (the host never resubmits either of these).
export function GoalOutcomeLine({ outcome }: { outcome: GoalOutcomeNotice }): JSX.Element {
  const label = outcome.outcome === 'met' ? 'Goal met' : 'Goal impossible';
  return (
    <ToolDisclosure
      testid="goal-outcome"
      variant={outcome.outcome === 'met' ? 'trigger goal-met' : 'trigger goal-impossible'}
      badge={
        <Target
          size={14}
          className="goal-outcome-icon"
          aria-label={outcome.outcome === 'met' ? 'goal met' : 'goal impossible'}
        />
      }
      summary={label}
      detail={<code>{outcome.reason}</code>}
    />
  );
}

// The agent disputing a goal ruling, and the judge's answer: quiet rows that expand to the argument or the judge's reason.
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
