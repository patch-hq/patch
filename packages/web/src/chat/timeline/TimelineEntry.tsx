import { formatClock } from '../../lib/formatDateTime.js';
import type { JSX } from 'react';
import { memo } from 'react';
import { Link } from 'react-router-dom';
import {
  hasTaskNotification,
  parseBackgroundTaskNotice,
  parseGoalAppeal,
  parseGoalOutcome,
  taskNotificationSummary,
  type BackgroundTaskNotice,
} from '@patch/wire';
import { parseAgentReturn, parseCallReply, parseChatSend } from '@patch/wire';
import { AgentMessageCard } from '../../components/AgentMessageCard.js';
import { hostOfflineSpan, isInterruption, recoveryLabel } from '@patch/wire';
import { CONNECT_PATH } from '../../components/ClaudeDisconnectedBanner.js';
import { presentFailure } from '../../lib/usage.js';
import type { ChatEventEntry, VoiceHandoffView } from '../../stores/chatStore.js';
import { VoiceHandoffRow } from '../../components/VoiceHandoffRow.js';
import { ASK_USER_QUESTION } from '../../lib/askUserQuestion.js';
import { QuestionCard } from '../../components/QuestionCard.js';
import { ToolDisclosure } from '../../components/ToolDisclosure.js';
import { ArtifactCard } from './MessageAttachments.js';
import { MessageEntry } from './MessageEntry.js';
import {
  AgentReturnLine,
  CallReplyCard,
  CompactionLine,
  FromChatCard,
  GoalAppealLine,
  GoalOutcomeLine,
  GoalTriggerLine,
  HandoffLinkLine,
  HookTriggerLine,
  JobTriggerLine,
  PermissionModeLine,
  SessionGoneLine,
  SyntheticNoticeLine,
  stripVoiceTag,
} from './NoticeLines.js';
import { PermissionCard } from './PermissionCard.js';
import { SystemContextText } from './messageParts.js';
import { ToolCall } from './tools/ToolCall.js';
import { ToolResult } from './tools/toolResult.js';
import { TrackNav } from './trackNav.js';

/** The seqs of every agent message drawn inside a hand-off's row. */
export function answerSeqsOf(handoffs: Record<number, VoiceHandoffView>): Set<number> {
  const seqs = new Set<number>();
  for (const h of Object.values(handoffs)) for (const seq of h.answerSeqs ?? []) seqs.add(seq);
  return seqs;
}

/** Where entry `i` sits in a run of consecutive "<host> was offline" lines for the same host. */
export function hostOfflineRun(
  timeline: readonly ChatEventEntry[],
  i: number,
): { isLast: boolean; hostName: string; span: string } | null {
  const parse = (e: ChatEventEntry | undefined) =>
    e && e.kind === 'message' && e.role === 'system' ? hostOfflineSpan(e, formatClock) : null;
  const here = parse(timeline[i]);
  if (!here) return null;
  let start = i;
  while (parse(timeline[start - 1])?.hostName === here.hostName) start--;
  let end = i;
  while (parse(timeline[end + 1])?.hostName === here.hostName) end++;
  if (start === end) return null;
  return {
    isLast: i === end,
    hostName: here.hostName,
    span: `${parse(timeline[start])!.from} to ${parse(timeline[end])!.to}`,
  };
}

// One transcript entry is one memoised render unit: the store keeps the identity of untouched entries.
export const TimelineEntry = memo(function TimelineEntry({
  entry,
  chatId,
  isJobTrigger,
  handoff,
  queuePos,
  queueScope,
  onPromoteHover,
  hostOnline,
  onPermission,
  onApproveAll,
  onQuestionAnswer,
  onQuestionAnswerAndSnooze,
  onQuestionCancel,
  onQuestionActivity,
  onUnqueue,
  onPromote,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  onRetryDelivery,
  onRetryTurn,
  onContinueTurn,
  onContinueInterrupted,
  onEditTurn,
  branchPoint,
  editAnchor,
  onSwitchTrack,
  tracks,
  attemptPageable,
  attemptAt,
  onAttemptAt,
}: {
  entry: ChatEventEntry;
  chatId: string;
  /** Whether an edit or a side thread here would fork. */
  branchPoint?: { edit: boolean; side: boolean } | undefined;
  /** Set on the newest interruption line of an Interrupted chat. */
  onContinueInterrupted?(): void;
  /** This is the job-spawned chat's trigger turn (see `firstUserSeq` above). */
  isJobTrigger?: boolean;
  /** Where the voice hand-off this entry is stands. */
  handoff?: VoiceHandoffView | undefined;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number;
  /** While a ↑ is hovered: `send` = goes with it, `stay` = stays queued. */
  queueScope?: 'send' | 'stay';
  onPromoteHover?(localId: string | null): void;
  hostOnline?: boolean;
  onPermission(
    requestId: string,
    approve: boolean,
    answers?: Record<string, string>,
    sessionAllow?: boolean,
    reason?: string,
  ): void;
  onApproveAll(): void;
  /** The user's `AskUserQuestion` selections. */
  onQuestionAnswer(requestId: string, answers: Record<string, string>): void;
  /** Only when the chat woke from a snooze to ask: answer, then snooze it again. */
  onQuestionAnswerAndSnooze?(requestId: string, answers: Record<string, string>): void;
  onQuestionCancel(requestId: string): void;
  onQuestionActivity(): void;
  onUnqueue?(localId: string): void;
  onPromote?(localId: string): void;
  /** The text in this queued message's open editor; absent while it is closed. */
  queuedDraft?: string;
  /** Open (text), update (text) or close (null) this queued message's editor. */
  onQueuedDraft?(localId: string, text: string | null): void;
  /** Save a queued message's edit (`chat.edit_queued_request`). */
  onEditQueued?(entry: ChatEventEntry, text: string): void;
  onRetryDelivery?(localId: string): void;
  /** Retry a `turnFailed` message (a brand new turn, not a re-send). */
  onRetryTurn?(entry: ChatEventEntry): void;
  /** Nudge a `turnStopped` chat onward with a fresh turn. */
  onContinueTurn?(): void;
  /** Edit this user turn, forking a new track from it. */
  onEditTurn?(seq: number, text: string): void;
  /** This turn is the one being edited in the main composer. */
  editAnchor?: boolean;
  onSwitchTrack?(branchId: string): void;
  /** Set when this turn is a fork point with more than one track. */
  tracks?: TrackNav;
  /** An attempt of this re-sent turn has replies or a failure to page to. */
  attemptPageable?: boolean;
  /** The attempt the pager is parked on; absent = the last. */
  attemptAt?: number;
  onAttemptAt?(seq: number, idx: number, lastSeq: number): void;
}): JSX.Element {
  // A completion notice reported by the layer underneath is its own entry, not a system message the reader has to decode.
  if (entry.kind === 'message' && entry.role === 'system') {
    // A reply Claude Code wrote itself, not the agent.
    if (entry.synthetic) return <SyntheticNoticeLine entry={entry} />;
    // The quiet line the record keeps of a host's absence.
    const away = hostOfflineSpan(entry, formatClock);
    if (away) {
      return (
        <div className="host-line" data-testid="host-line">
          <span>{away.hostName} was offline</span>
          <span className="mono">{`${away.from} to ${away.to}`}</span>
        </div>
      );
    }
    // Where a turn was cut off because its machine went down, with Continue on every surface while the chat is Interrupted.
    if (isInterruption(entry)) {
      return (
        <div className="delivery-status interrupted turn-stop-marker" data-testid="turn-cut-off">
          <span>Turn interrupted</span>
          {onContinueInterrupted ? (
            <button
              type="button"
              className="delivery-retry"
              data-testid="turn-cut-off-continue"
              onClick={() => onContinueInterrupted()}
            >
              Continue
            </button>
          ) : null}
        </div>
      );
    }
    // The host retrying a turn, said once in its own words.
    if (entry.recovery) {
      return (
        <div className="call-summary-line" data-testid="recovery-line">
          {recoveryLabel(entry.recovery)}
        </div>
      );
    }
    // A turn that moved to another account is a status note, the same quiet line as a call's cost.
    if (entry.accountSwitch) {
      return (
        <div className="call-summary-line" data-testid="account-switch">
          {entry.content ?? ''}
        </div>
      );
    }
    // The one quiet line a finished call leaves.
    if ((entry.content ?? '').startsWith('[call] ')) {
      const reply = parseCallReply((entry.content ?? '').slice('[call] '.length));
      if (reply) return <CallReplyCard reply={reply} />;
      return (
        <div className="call-summary-line" data-testid="call-summary">
          {(entry.content ?? '').slice('[call] '.length)}
        </div>
      );
    }
    const notice = parseBackgroundTaskNotice(entry.content ?? '');
    if (notice) return <BackgroundTaskEntry notice={notice} />;
    // A goal resolving met/impossible marks the transcript with a quiet system-role row rather than a new agent turn.
    const goalOutcome = parseGoalOutcome(entry.content ?? '');
    if (goalOutcome) return <GoalOutcomeLine outcome={goalOutcome} />;
    const goalAppeal = parseGoalAppeal(entry.content ?? '');
    if (goalAppeal) return <GoalAppealLine appeal={goalAppeal} />;
  }
  // A task completion still wrapped in its raw block (the host lifts it only on the live path) gets the quiet-line treatment.
  if (
    entry.kind === 'message' &&
    entry.role === 'user' &&
    hasTaskNotification(entry.content ?? '')
  ) {
    return <RawBackgroundTaskLine entry={entry} />;
  }
  // A job's trigger turn is transcript furniture: one quiet line.
  if (entry.kind === 'message' && entry.role === 'user' && (isJobTrigger || entry.jobTrigger)) {
    return <JobTriggerLine entry={entry} />;
  }
  // A hook `block` resubmit is transcript furniture too, but names the blocking hook(s).
  if (entry.kind === 'message' && entry.role === 'user' && entry.voiceHandoff) {
    return (
      <VoiceHandoffRow
        request={stripVoiceTag(entry.content ?? '')}
        handoff={handoff}
        at={entry.messageAt ?? entry.at}
      />
    );
  }
  // Another chat's `patch_send_to` landing here: "From <chat>", opening it.
  if (entry.kind === 'message' && entry.role === 'user') {
    const send = parseChatSend(entry.content ?? '');
    if (send) return <FromChatCard send={send} />;
  }
  // A side thread's conclusion arriving on this track.
  if (entry.kind === 'message' && entry.role === 'system' && entry.branchSendBack) {
    const from = entry.branchSendBack.fromBranchName ?? 'a side thread';
    const prefix = `From ${from}: `;
    const text = (entry.content ?? '').startsWith(prefix)
      ? (entry.content ?? '').slice(prefix.length)
      : (entry.content ?? '');
    return <AgentMessageCard direction="from" name={from} text={text} testid="branch-send-back" />;
  }
  // A background `patch_agent` finishing: the host delivers its reply as a machine turn.
  if (entry.kind === 'message' && entry.role === 'user') {
    const agentReturn = parseAgentReturn(entry.content ?? '');
    if (agentReturn) return <AgentReturnLine agentReturn={agentReturn} />;
  }
  // Anything else the host started on its own (self-wake, sweep nudge, todo advancing) is system input too, not a user bubble.
  if (entry.kind === 'message' && entry.role === 'user' && entry.origin === 'machine') {
    return <JobTriggerLine entry={entry} />;
  }
  if (entry.kind === 'message' && entry.role === 'user' && entry.hookTrigger) {
    return <HookTriggerLine entry={entry} />;
  }
  // A `not_met` resubmit, the same quiet-furniture treatment as a hook's `block` (it IS one, functionally).
  if (entry.kind === 'message' && entry.role === 'user' && entry.goalTrigger) {
    return <GoalTriggerLine entry={entry} />;
  }
  if (entry.kind === 'message') {
    return (
      <MessageEntry
        entry={entry}
        chatId={chatId}
        {...(queuePos !== undefined ? { queuePos } : {})}
        {...(queueScope ? { queueScope } : {})}
        {...(onPromoteHover ? { onPromoteHover } : {})}
        {...(hostOnline !== undefined ? { hostOnline } : {})}
        {...(onUnqueue ? { onUnqueue } : {})}
        {...(onPromote ? { onPromote } : {})}
        {...(queuedDraft !== undefined ? { queuedDraft } : {})}
        {...(onQueuedDraft ? { onQueuedDraft } : {})}
        {...(onEditQueued ? { onEditQueued } : {})}
        {...(onRetryDelivery ? { onRetryDelivery } : {})}
        {...(onRetryTurn ? { onRetryTurn } : {})}
        {...(onContinueTurn ? { onContinueTurn } : {})}
        {...(onEditTurn ? { onEditTurn } : {})}
        {...(branchPoint ? { branchPoint } : {})}
        {...(editAnchor ? { editAnchor } : {})}
        {...(onSwitchTrack ? { onSwitchTrack } : {})}
        {...(tracks ? { tracks } : {})}
        {...(attemptPageable ? { attemptPageable } : {})}
        {...(attemptAt !== undefined ? { attemptAt } : {})}
        {...(onAttemptAt ? { onAttemptAt } : {})}
      />
    );
  }
  if (entry.kind === 'tool_call') {
    return <ToolCall entry={entry} chatId={chatId} />;
  }
  if (entry.kind === 'artifact') {
    return <ArtifactCard entry={entry} chatId={chatId} />;
  }
  if (entry.kind === 'compaction') {
    return <CompactionLine entry={entry} />;
  }
  if (entry.kind === 'permission_mode') {
    return <PermissionModeLine entry={entry} />;
  }
  if (entry.kind === 'note') {
    return (
      <div className="system-context-group" data-testid="note-entry">
        <ToolDisclosure
          testid="note"
          variant="system-context"
          summary={entry.noteLabel ?? 'Note'}
          detail={<SystemContextText text={entry.content ?? ''} />}
        />
      </div>
    );
  }
  if (entry.kind === 'handoff') {
    return (
      <div className="mode-change" data-testid="handoff-divider">
        <span className="mode-change-label">{entry.content ?? ''}</span>
      </div>
    );
  }
  if (entry.kind === 'handoff_link') {
    return <HandoffLinkLine entry={entry} />;
  }
  if (entry.kind === 'session_gone') {
    return <SessionGoneLine entry={entry} chatId={chatId} />;
  }
  // (attachments render inline within the message branch above)
  if (entry.kind === 'tool_result') {
    return <ToolResult entry={entry} />;
  }
  if (entry.kind === 'permission') {
    // The agent asking the user to choose is not an approval, and gets the question card instead of Approve/Deny.
    if (entry.tool === ASK_USER_QUESTION) {
      return (
        <QuestionCard
          entry={entry}
          onAnswer={onQuestionAnswer}
          onAnswerAndSnooze={onQuestionAnswerAndSnooze}
          onCancel={onQuestionCancel}
          onActivity={onQuestionActivity}
        />
      );
    }
    return (
      <PermissionCard
        entry={entry}
        chatId={chatId}
        onPermission={onPermission}
        onApproveAll={onApproveAll}
      />
    );
  }
  if (entry.kind === 'error') {
    // A failed turn, rendered in the transcript where the missing reply is.
    return (
      <div className="turn-error" role="alert" data-testid="turn-error">
        <span className="turn-error-body">{presentFailure(entry.content ?? '')}</span>
        {entry.errorCode === 'chatgpt_login_required' ? (
          <Link className="turn-error-action" to={CONNECT_PATH} data-testid="turn-error-sign-in">
            Sign in
          </Link>
        ) : entry.errorCode !== undefined && entry.errorCode !== 'sdk_error' ? (
          <code className="turn-error-code">{entry.errorCode}</code>
        ) : null}
      </div>
    );
  }
  return <div className="system">{entry.content}</div>;
});

/** A background task the agent layer has finished. */
function BackgroundTaskEntry({ notice }: { notice: BackgroundTaskNotice }): JSX.Element {
  const meta = [
    notice.kind,
    notice.status,
    ...(notice.exitCode === null ? [] : [`exit ${notice.exitCode}`]),
  ].join(' · ');
  return (
    <div className="bg-task" data-testid="bg-task">
      <span className="bg-task-badge" data-testid="bg-task-badge" title="Claude Code">
        <ClaudeMark />
      </span>
      <span className="bg-task-title" data-testid="bg-task-title">
        {notice.description}
      </span>
      <span className="bg-task-meta">{meta}</span>
    </div>
  );
}

/** A background task completion the surface received as a raw `<task-notification>` user turn. */
function RawBackgroundTaskLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const content = entry.content ?? '';
  return (
    <ToolDisclosure
      testid="bg-task-notice"
      variant="trigger bg-task-line"
      summary={taskNotificationSummary(content) ?? 'Background task'}
      badge={
        <span className="bg-task-badge" data-testid="bg-task-notice-badge" title="Claude Code">
          <ClaudeMark />
        </span>
      }
      detail={<code>{content}</code>}
    />
  );
}

/** Claude's burst mark, drawn so the badge needs no image asset. */
function ClaudeMark(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" aria-label="Claude Code" role="img">
      <g stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" transform="translate(12 12)">
        {[0, 36, 72, 108, 144].map((deg) => (
          <line key={deg} x1="0" y1="-8.5" x2="0" y2="8.5" transform={`rotate(${deg})`} />
        ))}
      </g>
    </svg>
  );
}
