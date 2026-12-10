import type { JSX } from 'react';
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { isTransientChatError, isTurnFailureCode, parseChatSend } from '@patch/wire';
import { jobSpawnLine } from '@patch/wire/rows';
import { AgentMessageCard } from '../../components/AgentMessageCard.js';
import { CONNECT_PATH } from '../../components/ClaudeDisconnectedBanner.js';
import { TurnFailure } from './TurnFailure.js';
import type { ChatEventEntry, VoiceHandoffView } from '../../stores/chatStore.js';
import { VoiceHandoffRow } from '../../components/VoiceHandoffRow.js';
import { ASK_USER_QUESTION } from '../../lib/askUserQuestion.js';
import { QuestionCard } from '../../components/QuestionCard.js';
import { ArtifactCard } from './MessageAttachments.js';
import { MessageEntry } from './MessageEntry.js';
import { FromChatCard, stripVoiceTag } from './NoticeLines.js';
import { PermissionCard } from './PermissionCard.js';
import { SystemLines } from './SystemLine.js';
import { ToolCall } from './tools/ToolCall.js';
import { ToolResult } from './tools/toolResult.js';
import { TrackNav } from './trackNav.js';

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
  /** Retry a failed message (a brand new turn, not a re-send). */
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
  // What Patch or the agent layer said, and the turns Patch started itself: one quiet line.
  const line =
    entry.line ??
    (isJobTrigger && entry.kind === 'message' && entry.role === 'user'
      ? jobSpawnLine(entry.content ?? '')
      : undefined);
  if (line) return <SystemLines entries={[{ ...entry, line }]} chatId={chatId} />;
  if (entry.kind === 'message' && entry.role === 'user' && entry.voiceHandoff) {
    return (
      <VoiceHandoffRow
        request={stripVoiceTag(entry.content ?? '')}
        handoff={handoff}
        at={entry.messageAt}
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
  // (attachments render inline within the message branch above)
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
    if (isTransientChatError(entry.errorCode)) {
      return (
        <div className="host-line" data-testid="host-connection-lost">
          Host connection lost
        </div>
      );
    }
    if (entry.errorCode !== undefined && isTurnFailureCode(entry.errorCode)) {
      return (
        <TurnFailure
          chatId={chatId}
          failure={entry.turnFailure ?? { code: entry.errorCode, message: entry.content ?? '' }}
          {...(onContinueTurn
            ? { onRetry: () => onRetryTurn?.(entry), onContinue: onContinueTurn }
            : {})}
        />
      );
    }
    // Any other failure, in the transcript where the missing reply is.
    return (
      <div className="turn-error" role="alert" data-testid="turn-error">
        <span className="turn-error-body">{entry.content}</span>
        {entry.errorCode === 'chatgpt_login_required' ? (
          <Link className="turn-error-action" to={CONNECT_PATH} data-testid="turn-error-sign-in">
            Sign in
          </Link>
        ) : entry.errorCode !== undefined ? (
          <code className="turn-error-code">{entry.errorCode}</code>
        ) : null}
      </div>
    );
  }
  return <ToolResult entry={entry} />;
});
