import type { JSX } from 'react';
import { labelForRun, toolSource } from '@patch/wire';
import { useChatStore } from '../../../stores/chatStore.js';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { failureText, toolCallSummary } from '../../../lib/toolSummary.js';
import {
  ToolDisclosure,
  boxTime,
  cancelRequested,
  requestToolCancel,
  type ToolBoxState,
} from '../../../components/ToolDisclosure.js';
import { chatNameOf, isQuestionTool, matchesPermission, turnStartOf } from '../timelineShared.js';
import { EditToolCall } from './EditToolCall.js';
import { isEditToolCall, isFileWriteTool } from './toolKinds.js';
import { rendererFor } from './toolRenderers.js';
import { ToolFields } from './toolResult.js';

// Tool calls render COLLAPSED by default (spec/14 ## Main chat panel: "Tool
// calls: collapsed by default with one-line summary; click to expand full args
// + result"). File-edit tools expand to a read-only unified diff (spec/14
// "Diffs: inline unified diff view for file-edit tools").
export function ToolCall({
  entry,
  result,
  chatId,
}: {
  entry: ChatEventEntry;
  /** This call's own tool_result, folded into the same row (spec/14). */
  result?: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const args = (entry.toolArgs ?? {}) as Record<string, unknown>;
  const isEdit = isEditToolCall(entry);
  // Open means no result yet and the call id is still in the chat's open-call set. Keyed on this call, not chat-wide activity, so a cancelled call stops ticking when a later queued turn runs.
  const isCallOpen = useChatStore((s) => {
    const callId = entry.callId;
    return !!callId && !!s.chats[chatId]?.openCallIds?.includes(callId);
  });
  // The clock runs from the wire's `startedAt`, so reopening a chat does not restart it. No clock for a question or a call still awaiting approval: neither is running.
  const awaitingApproval = useChatStore(
    (s) => !!s.chats[chatId]?.pendingPermissions.some((p) => matchesPermission(entry, p)),
  );
  const ownLabel = useChatStore((s) => {
    const id = entry.callId;
    return id === undefined ? undefined : s.toolRunSummaries[chatId]?.[id];
  });
  // The whole turn's clock, shown beside the call's own: the per-call timer
  // restarts with every call, so a long run of short calls never reads as long.
  const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
  const runningSince =
    !result && isCallOpen && !awaitingApproval && !isQuestionTool(entry.tool)
      ? { at: entry.startedAt, turn: turnSince }
      : undefined;

  // One-line summary, derived the same way a collapsed run labels its calls. A file edit names its path (the click target for its diff). A lone call is a run of one, so the host narrates it too.
  const renderer = rendererFor(entry.tool);
  const aiLabel = !isEdit ? labelForRun(ownLabel, [entry.callId])?.summary : null;
  const settled = result !== undefined || runningSince === undefined;
  const summary = isEdit
    ? `${settled ? 'Edited' : 'Editing'} ${String(args.file_path)}`
    : (renderer?.summary?.(args, settled) ??
      aiLabel ??
      toolCallSummary(entry.tool, entry.toolArgs, chatNameOf, settled));
  const boxState: ToolBoxState = result?.toolIsError
    ? 'failed'
    : runningSince !== undefined
      ? 'working'
      : 'done';
  const box = {
    state: boxState,
    source: toolSource(entry.tool),
    time: boxTime(entry.startedAt ?? entry.at),
  };

  const card = renderer?.card?.({ entry, result, chatId, args, summary, time: box.time });
  if (card) return card;

  // The summary opens the docked diff editor for every file in the same edit; the chevron toggles an inline read-only diff. The two are independent.
  if (isEdit) {
    const filePath = String(args.file_path);
    const oldStr = typeof args.old_string === 'string' ? args.old_string : '';
    const newStr = typeof args.new_string === 'string' ? args.new_string : '';
    return (
      <EditToolCall
        chatId={chatId}
        filePath={filePath}
        oldStr={oldStr}
        newStr={newStr}
        summary={summary}
        time={box.time}
      />
    );
  }

  // A call that failed says why under its header, without opening the box.
  const failure = result?.toolIsError ? failureText(result.toolResult) : undefined;

  // Collapsed the row still reads as the call; expanded it shows the args it
  // was made with AND what came back, since those are two halves of one event.
  return (
    <ToolDisclosure
      {...(entry.callId ? { openKey: entry.callId } : {})}
      testid="tool-call"
      summary={summary}
      {...box}
      {...(runningSince !== undefined ? { runningSince } : {})}
      {...(runningSince !== undefined && renderer?.cancellable && entry.callId
        ? { onCancel: () => requestToolCancel(chatId, entry.callId!) }
        : {})}
      {...(result?.toolIsError && entry.callId && cancelRequested.has(entry.callId)
        ? { cancelledChip: true }
        : {})}
      {...(failure !== undefined
        ? {
            extra: (
              <div className="tool-call-failure" data-testid="tool-call-failure">
                {failure}
              </div>
            ),
          }
        : {})}
      detail={
        <>
          <ToolFields value={entry.toolArgs} />
          {result ? (
            <div className="tool-result-inline" data-testid="tool-call-result">
              {isFileWriteTool(entry.tool) && !result.toolIsError ? (
                // The tool's own reply is addressed to the model ("no need to
                // Read it back"); a person gets the outcome. Errors stay raw.
                <span className="tool-field-scalar">
                  {typeof args['file_path'] === 'string' ? `Saved ${args['file_path']}` : 'Saved'}
                </span>
              ) : (
                <ToolFields value={result.toolResult} />
              )}
            </div>
          ) : null}
        </>
      }
    />
  );
}
