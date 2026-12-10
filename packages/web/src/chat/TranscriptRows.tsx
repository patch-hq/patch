import type { JSX } from 'react';
import { modelHasCapability, sendToCall, turnEndOffersContinue } from '@patch/wire';
import type { Row } from '@patch/wire/rows';
import type { ChatRow } from '../stores/types.js';
import { resnoozeTarget } from '../lib/resnoozeAfterAnswer.js';
import { SnoozeDivider } from '../components/SnoozeDivider.js';
import type { TranscriptModel } from './derive/transcriptModel.js';
import { mcpAppCards } from './timeline/MessageAttachments.js';
import { SentToCard } from './timeline/NoticeLines.js';
import { SystemLines } from './timeline/SystemLine.js';
import { TimelineEntry } from './timeline/TimelineEntry.js';
import { TurnStopMarker } from './timeline/messageParts.js';
import { ToolCall } from './timeline/tools/ToolCall.js';
import { ToolGroup } from './timeline/tools/ToolGroup.js';
import type { useChatActions } from './useChatActions.js';
import type { useTurnActions } from './useTurnActions.js';

type ChatActions = ReturnType<typeof useChatActions>;
type TurnActions = ReturnType<typeof useTurnActions>;

/** What the rows need beyond the rows themselves. Callbacks keep their identity across renders (TimelineEntry is memoised). */
export interface TranscriptView {
  chatId: string;
  row: ChatRow;
  model: TranscriptModel;
  hostOnline: boolean;
  actions: ChatActions;
  turns: TurnActions;
  handleAttemptAt: (seq: number, idx: number, lastSeq: number) => void;
}

/** The rows as elements; a row's key is its own, so loading an older page or a shifting queue remounts nothing. */
export function renderRows(rows: readonly Row[], v: TranscriptView): JSX.Element[] {
  const { chatId, row, model, actions: a, turns: t } = v;
  const out: JSX.Element[] = [];
  for (const r of rows) {
    if (model.limitTail.has(r.key)) continue;
    switch (r.kind) {
      case 'turnEnd':
        out.push(
          <TurnStopMarker
            key={r.key}
            text={r.text}
            onContinueTurn={
              model.continueTurnId === r.turnId && turnEndOffersContinue(r)
                ? a.handleContinueTurn
                : undefined
            }
          />,
        );
        break;
      case 'snooze':
        out.push(<SnoozeDivider key={r.key} record={r.record} />);
        break;
      case 'sentTo': {
        const head = sendToCall(r.call.tool, r.call.toolArgs);
        if (!head) throw new Error(`sentTo row ${r.key} is not a send`);
        out.push(
          <SentToCard
            key={r.key}
            chatId={head.chatId}
            parentChatId={chatId}
            message={head.message}
            extraTargets={r.targets}
            {...(r.result?.toolIsError ? { failed: true } : {})}
          />,
        );
        break;
      }
      case 'tool':
        out.push(
          <ToolCall key={r.key} entry={r.call} result={r.result} chatId={chatId} />,
          ...mcpAppCards([r], chatId),
        );
        break;
      case 'toolRun':
        out.push(
          <ToolGroup key={r.key} runs={r.calls} chatId={chatId} />,
          ...mcpAppCards(r.calls, chatId),
        );
        break;
      case 'lines':
        out.push(<SystemLines key={r.key} entries={r.entries} chatId={chatId} />);
        break;
      case 'entry': {
        const entry = r.entry;
        // Retry and Continue sit on the failure of the newest turn, when that is the one it still has.
        const failedTurn =
          entry.turnFailure !== undefined && entry.turnSeq === model.failedTurnSeq
            ? rows.find((x) => x.kind === 'entry' && x.entry.seq === entry.turnSeq)
            : undefined;
        const failureTurn =
          failedTurn?.kind === 'entry' &&
          failedTurn.entry.turnFailure?.seq === entry.turnFailure?.seq
            ? failedTurn.entry
            : undefined;
        const queuePos = entry.queued ? model.queued.indexOf(r) + 1 : undefined;
        out.push(
          <TimelineEntry
            key={r.key}
            entry={entry}
            chatId={chatId}
            isJobTrigger={entry.seq === model.firstUserSeq}
            {...(r.handoff ? { handoff: r.handoff } : {})}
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
            {...(failureTurn
              ? {
                  onRetryTurn: () => t.handleRetryTurn(failureTurn),
                  onContinueTurn: a.handleContinueTurn,
                }
              : { onRetryTurn: t.handleRetryTurn })}
            onEditTurn={t.handleEditTurn}
            branchPoint={t.branchPoints.get(entry.seq)}
            {...(t.turnEdit?.seq === entry.seq && !entry.queued ? { editAnchor: true } : {})}
            onSwitchTrack={t.handleSwitchTrack}
            tracks={t.trackNav.get(entry.seq)}
            {...(entry.pageable ? { attemptPageable: true } : {})}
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
