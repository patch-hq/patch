import React from 'react';
import { AgentMessageCard } from '../../AgentMessageCard';
import { FromChatCard } from './AgentCards';
import { ArtifactCard } from './ArtifactCard';
import type { ChatEventEntry, VoiceHandoffView } from '../../../stores/chatStore';
import { MessageBubble } from './MessageBubble';
import { TurnErrorRow } from './TurnErrorRow';
import { PermissionItem } from './PermissionCards';
import { SystemLines } from './SystemLine';
import { ToolCallItem } from './ToolCallItem';
import { ToolResultItem } from './ToolResultBody';
import { VoiceHandoffRow } from '../../VoiceHandoffRow';
import { parseChatSend } from '@patch/wire';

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
  // What Patch or the agent layer said, and the turns Patch started itself: one quiet line.
  if (entry.line) return <SystemLines entries={[entry]} chatId={chatId} />;
  // Another chat's `patch_send_to` landing here: "From <chat>", opening it.
  if (entry.kind === 'message' && (entry.role ?? 'assistant') === 'user') {
    const send = parseChatSend(entry.content ?? '');
    if (send) return <FromChatCard send={send} />;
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
  if (entry.kind === 'permission') return <PermissionItem chatId={chatId} entry={entry} />;
  if (entry.kind === 'error') return <TurnErrorRow chatId={chatId} entry={entry} />;
  return null;
});
