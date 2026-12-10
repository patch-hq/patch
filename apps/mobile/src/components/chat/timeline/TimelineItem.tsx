import React from 'react';
import { accountSwitchLine } from '../../../lib/usage';
import { AgentMessageCard } from '../../AgentMessageCard';
import { AgentReturnItem, CallReplyCard, FromChatCard } from './AgentCards';
import { ArtifactCard } from './ArtifactCard';
import type { ChatEventEntry, VoiceHandoffView } from '../../../stores/chatStore';
import { ContextDisclosure } from '../../ContextDisclosure';
import {
  AutomatedTurnItem,
  CutOffLine,
  HandoffRow,
  HostWasOfflineLine,
  SessionGoneRow,
  TaskNotificationItem,
  TurnErrorRow,
} from './SystemRows';
import { clock } from '../status/useAwareItems';
import { MessageBubble } from './MessageBubble';
import { PermissionItem } from './PermissionCards';
import { Text, View } from 'react-native';
import { ToolCallItem } from './ToolCallItem';
import { ToolResultItem } from './ToolResultBody';
import { GoalEventLine, GoalTurnLine } from './GoalEventLine';
import { VoiceHandoffRow } from '../../VoiceHandoffRow';
import {
  hasTaskNotification,
  parseAgentReturn,
  parseCallReply,
  parseChatSend,
  hostOfflineSpan,
  isInterruption,
  recoveryLabel,
} from '@patch/wire';
import { compactionFigures } from '@patch/wire/rows';
import { space, textMin, useTheme } from '../../../lib/theme';

// Memoised: entries are immutable, so a row re-renders only when its own entry object is replaced.
export const TimelineItem = React.memo(function TimelineItem({
  entry,
  chatId,
  result,
  sendTargets,
  handoff,
  queuePos,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  branchPoint,
}: {
  entry: ChatEventEntry;
  chatId: string;
  /** spec/04 § Forking — whether an edit or a side thread here would fork. */
  branchPoint?: { edit: boolean; side: boolean };
  /** This call's own tool_result, folded into the same row (spec/15). */
  result?: ChatEventEntry;
  /** The same message also went to these chats (a grouped "Sent to" card). */
  sendTargets?: readonly { chatId: string; failed: boolean }[];
  /** spec/15 § Chat detail — hand-off rows: where the voice hand-off this entry is stands. */
  handoff?: VoiceHandoffView;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number;
  /** spec/04 § Edit — the text in this queued message's open editor. */
  queuedDraft?: string;
  onQueuedDraft?(localId: string, text: string | null): void;
  onEditQueued?(entry: ChatEventEntry, text: string): void;
}): React.ReactElement | null {
  const colors = useTheme();
  // spec/02 § Background task completions — a completion still wrapped in its raw block (replay, older
  // host) is a quiet collapsed row, not a bubble (same as web, spec/14).
  if (
    entry.kind === 'message' &&
    (entry.role ?? 'assistant') === 'user' &&
    hasTaskNotification(entry.content ?? '')
  ) {
    return <TaskNotificationItem entry={entry} />;
  }
  // A user-role turn nobody typed: a finished background `patch_agent`, or another chat's `patch_send_to`.
  if (entry.kind === 'message' && (entry.role ?? 'assistant') === 'user') {
    const agentReturn = parseAgentReturn(entry.content ?? '');
    if (agentReturn) return <AgentReturnItem agentReturn={agentReturn} />;
    // Another chat's `patch_send_to` landing here: "From <chat>", opening it.
    const send = parseChatSend(entry.content ?? '');
    if (send) return <FromChatCard send={send} />;
    // The turn that starts a goal is its row; a nudge or a question turn says nothing the `checked` row has not.
    if (entry.goalTrigger)
      return entry.goalTrigger.kind === 'started' ? <GoalTurnLine entry={entry} /> : null;
    // A turn Patch started itself (watch update, wake, todo, job, hook) is system furniture, not the user's words.
    if (entry.origin === 'machine' || entry.jobTrigger || entry.hookTrigger)
      return <AutomatedTurnItem entry={entry} />;
  }
  // spec/15 § Chat detail — hand-off rows: what the call's voice agent asked the
  // chat's agent, with its answer inside.
  if (entry.kind === 'message' && entry.voiceHandoff) {
    return (
      <VoiceHandoffRow
        request={(entry.content ?? '').replace(/^\[voice[^\]]*\]\s*/, '')}
        handoff={handoff}
        at={entry.messageAt}
      />
    );
  }
  // spec/04 § Send back — a side thread's conclusion arriving on this track.
  if (entry.kind === 'message' && entry.role === 'system' && entry.branchSendBack) {
    const from = entry.branchSendBack.fromBranchName ?? 'a side thread';
    const prefix = `From ${from}: `;
    const body = entry.content ?? '';
    return (
      <AgentMessageCard
        direction="from"
        name={from}
        text={body.startsWith(prefix) ? body.slice(prefix.length) : body}
        testID="branch-send-back"
      />
    );
  }
  if (entry.kind === 'message' && entry.role === 'system' && isInterruption(entry)) {
    return <CutOffLine chatId={chatId} seq={entry.seq} />;
  }
  const hostAway =
    entry.kind === 'message' && entry.role === 'system' ? hostOfflineSpan(entry, clock) : null;
  if (hostAway)
    return (
      <HostWasOfflineLine
        hostName={hostAway.hostName}
        span={`${hostAway.from} to ${hostAway.to}`}
      />
    );
  if (
    entry.kind === 'message' &&
    entry.role === 'system' &&
    (entry.content ?? '').startsWith('[call] ')
  ) {
    const reply = parseCallReply((entry.content ?? '').slice('[call] '.length));
    if (reply) return <CallReplyCard reply={reply} />;
    return (
      <Text
        testID="call-summary"
        style={{
          fontSize: textMin,
          color: colors.ink3,
          marginBottom: space.sm,
          alignSelf: 'center',
        }}
      >
        {(entry.content ?? '').slice('[call] '.length)}
      </Text>
    );
  }
  if (entry.kind === 'goal_event' && entry.goalEvent)
    return <GoalEventLine event={entry.goalEvent} />;
  if (entry.kind === 'note') {
    return (
      <View testID="note-entry" style={{ marginBottom: space.sm }}>
        <ContextDisclosure
          testID="note"
          summary={entry.noteLabel ?? 'Note'}
          text={entry.content ?? ''}
        />
      </View>
    );
  }
  if (entry.kind === 'message' && entry.recovery) {
    return (
      <Text
        testID="recovery-line"
        style={{
          fontSize: textMin,
          color: colors.ink3,
          marginBottom: space.sm,
          alignSelf: 'center',
        }}
      >
        {recoveryLabel(entry.recovery)}
      </Text>
    );
  }
  if (entry.kind === 'message' && entry.accountSwitch) {
    return (
      <Text
        testID="account-switch"
        style={{
          fontSize: textMin,
          color: colors.ink3,
          marginBottom: space.sm,
          alignSelf: 'center',
        }}
      >
        {accountSwitchLine(entry.accountSwitch)}
      </Text>
    );
  }
  if (entry.kind === 'message' && entry.synthetic) {
    return (
      <Text
        testID="synthetic-notice"
        style={{ fontSize: textMin, color: colors.ink3, marginBottom: space.sm }}
      >
        <Text style={{ fontWeight: '500' }}>Claude Code</Text>
        {`  ${entry.content ?? ''}`}
      </Text>
    );
  }
  if (entry.kind === 'message') {
    return (
      <MessageBubble
        chatId={chatId}
        entry={entry}
        branchPoint={branchPoint}
        queuePos={queuePos}
        queuedDraft={queuedDraft}
        onQueuedDraft={onQueuedDraft}
        onEditQueued={onEditQueued}
      />
    );
  }
  if (entry.kind === 'session_gone') {
    // spec/04 § Resume — the provider session is gone: the record stays
    // readable and Start a linked chat carries the context over, visibly.
    return <SessionGoneRow entry={entry} chatId={chatId} />;
  }
  if (entry.kind === 'handoff' || entry.kind === 'handoff_link') {
    // spec/04 § Handoff budget — the provider-switch divider (the host's own
    // one-line record) and the row saying the chat was continued in a linked
    // fresh chat, which opens it.
    return <HandoffRow entry={entry} />;
  }
  if (entry.kind === 'compaction' && entry.compaction) {
    return (
      <View testID="compaction-entry" style={{ marginBottom: space.sm }}>
        <ContextDisclosure
          testID="compaction"
          summary={entry.content ?? ''}
          text={compactionFigures(entry.compaction)
            .map(([label, value]) => `${label}: ${value}`)
            .join('\n')}
        />
      </View>
    );
  }
  if (entry.kind === 'permission_mode') {
    // spec/15 § Chat detail — where the permission mode changed: a rule across
    // the stream with the host's one-line record on it. Nothing to open; the
    // line is the whole fact.
    return (
      <View
        testID="permission-mode-change"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          marginBottom: space.sm,
        }}
      >
        <View style={{ flex: 1, height: 1, backgroundColor: colors.lineSoft }} />
        <Text style={{ color: colors.ink3, fontSize: textMin }}>{entry.content}</Text>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.lineSoft }} />
      </View>
    );
  }
  if (entry.kind === 'artifact') {
    return <ArtifactCard entry={entry} />;
  }
  if (entry.kind === 'tool_call') {
    return (
      <ToolCallItem
        chatId={chatId}
        entry={entry}
        result={result}
        {...(sendTargets ? { sendTargets } : {})}
      />
    );
  }
  if (entry.kind === 'tool_result') {
    return <ToolResultItem entry={entry} />;
  }
  if (entry.kind === 'error') return <TurnErrorRow chatId={chatId} entry={entry} />;
  if (entry.kind === 'permission') return <PermissionItem chatId={chatId} entry={entry} />;
  return null;
});
