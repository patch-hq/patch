import { modelHasCapability } from '@patch/wire';
import type { VoiceHandoffView } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import { resnoozeTarget } from '../lib/resnoozeAfterAnswer.js';
import { SnoozeDivider } from '../components/SnoozeDivider.js';
import type { PlanItem, TranscriptModel } from './derive/transcriptPlan.js';
import { mcpAppCards } from './timeline/MessageAttachments.js';
import { SentToCard } from './timeline/NoticeLines.js';
import { TimelineEntry } from './timeline/TimelineEntry.js';
import { TurnStopMarker } from './timeline/messageParts.js';
import { ToolCall } from './timeline/tools/ToolCall.js';
import { ToolGroup } from './timeline/tools/ToolGroup.js';
import type { useChatActions } from './useChatActions.js';
import type { useTurnActions } from './useTurnActions.js';

type ChatActions = ReturnType<typeof useChatActions>;
type TurnActions = ReturnType<typeof useTurnActions>;

/** What the rows need beyond the plan. Callbacks keep their identity across renders (TimelineEntry is memoised). */
export interface TranscriptView {
  chatId: string;
  row: ChatRow;
  model: TranscriptModel;
  voiceHandoffs: Record<number, VoiceHandoffView>;
  hostOnline: boolean;
  actions: ChatActions;
  turns: TurnActions;
  handleAttemptAt: (seq: number, idx: number, lastSeq: number) => void;
}

/** A row's key is a durable fact of its entry, never its list position, so loading an older page or a shifting queue remounts nothing. */
function rowKey(e: ChatEventEntry): string {
  if (e.localId !== undefined) return `q-${e.localId}`;
  if (e.callId) return `${e.kind}-${e.callId}`;
  return `${e.kind}-${e.seq}`;
}

/** The plan as elements. */
export function renderPlan(items: PlanItem[], v: TranscriptView): JSX.Element[] {
  const { chatId, row, model, actions: a, turns: t } = v;
  const out: JSX.Element[] = [];
  for (const item of items) {
    switch (item.kind) {
      case 'stopMarker':
        out.push(
          <TurnStopMarker
            key={`stop-${item.mark.turnId}`}
            mark={item.mark}
            onContinueTurn={item.offersContinue ? a.handleContinueTurn : undefined}
          />,
        );
        break;
      case 'snoozeDivider':
        out.push(<SnoozeDivider key={`snooze-${item.record.startedAt}`} record={item.record} />);
        break;
      case 'sentTo':
        out.push(
          <SentToCard
            key={`sent-${item.key}`}
            chatId={item.head.chatId}
            parentChatId={chatId}
            message={item.head.message}
            extraTargets={item.targets}
            {...(item.failed ? { failed: true } : {})}
          />,
        );
        break;
      case 'tool':
        out.push(
          <ToolCall
            key={rowKey(item.entry)}
            entry={item.entry}
            result={item.result}
            chatId={chatId}
          />,
          ...(item.apps ? mcpAppCards([item.entry, item.result], chatId) : []),
        );
        break;
      case 'toolGroup':
        out.push(
          <ToolGroup
            key={`g-${item.entries[0] ? rowKey(item.entries[0]) : item.index}`}
            entries={item.entries}
            chatId={chatId}
          />,
          ...mcpAppCards(item.entries, chatId),
        );
        break;
      case 'entry': {
        const { entry, index: i } = item;
        const queuePos = entry.queued ? i - model.queuedFrom + 1 : undefined;
        out.push(
          <TimelineEntry
            key={rowKey(entry)}
            entry={item.shown}
            chatId={chatId}
            isJobTrigger={entry.seq === model.firstUserSeq}
            {...(entry.kind === 'message' && entry.voiceHandoff
              ? { handoff: v.voiceHandoffs[entry.seq] }
              : {})}
            queuePos={queuePos}
            {...(entry.queued && model.promoteHoverPos !== null && queuePos !== undefined
              ? { queueScope: queuePos <= model.promoteHoverPos ? 'send' : 'stay' }
              : {})}
            onPromoteHover={a.setPromoteHover}
            hostOnline={v.hostOnline}
            onPermission={a.handlePermission}
            onApproveAll={a.handleApproveAllPending}
            onQuestionAnswer={a.handleQuestionAnswer}
            {...(resnoozeTarget(row, Date.now()) !== null
              ? { onQuestionAnswerAndSnooze: a.handleQuestionAnswerAndSnooze }
              : {})}
            onQuestionCancel={a.handleQuestionCancel}
            onQuestionActivity={a.handleQuestionActivity}
            onUnqueue={a.handleUnqueue}
            {...(modelHasCapability(row.model, 'interrupt') ? { onPromote: a.handlePromote } : {})}
            onQueuedDraft={a.handleQueuedDraft}
            onEditQueued={a.handleEditQueued}
            {...(a.queuedEdit !== null && entry.queued && entry.localId === a.queuedEdit.localId
              ? { queuedDraft: a.queuedEdit.text }
              : {})}
            onRetryDelivery={a.handleRetryDelivery}
            onRetryTurn={t.handleRetryTurn}
            onContinueTurn={a.handleContinueTurn}
            {...(model.interruptedLineSeq !== undefined && entry.seq === model.interruptedLineSeq
              ? { onContinueInterrupted: a.handleContinueInterrupted }
              : {})}
            onEditTurn={t.handleEditTurn}
            branchPoint={t.branchPoints.get(entry.seq)}
            {...(t.turnEdit?.seq === entry.seq && !entry.queued ? { editAnchor: true } : {})}
            onSwitchTrack={t.handleSwitchTrack}
            tracks={t.trackNav.get(entry.seq)}
            {...(model.paging.pageable.get(entry.seq) ? { attemptPageable: true } : {})}
            {...(model.attemptSel.has(entry.seq)
              ? { attemptAt: model.attemptSel.get(entry.seq)! }
              : {})}
            onAttemptAt={v.handleAttemptAt}
          />,
        );
        break;
      }
    }
  }
  return out;
}
