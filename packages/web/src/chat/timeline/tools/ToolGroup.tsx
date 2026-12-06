import { memo } from 'react';
import { labelForRun, toolSource } from '@patch/wire';
import { useChatStore } from '../../../stores/chatStore.js';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { toolCallSummary, toolRunNarrative } from '../../../lib/toolSummary.js';
import {
  ToolDisclosure,
  boxTime,
  requestToolCancel,
  toolRowOpen,
  type ToolBoxState,
} from '../../../components/ToolDisclosure.js';
import { chatNameOf, isQuestionTool, turnStartOf } from '../timelineShared.js';
import { ToolCall } from './ToolCall.js';
import { rendererFor } from './toolRenderers.js';
import { ToolResult, pairedResult } from './toolResult.js';

// A run of tool calls and results is one line: the host's AI summary once the run closes, otherwise a count by kind. Expanding mounts the same rows an ungrouped run would. Memoised element-wise, so a live turn re-renders only the group it lands in.
export const ToolGroup = memo(
  function ToolGroup({ entries, chatId }: { entries: ChatEventEntry[]; chatId: string }) {
    const calls = entries.filter((e) => e.kind === 'tool_call');
    // A run that grew out of a call the user already opened starts open.
    const open = calls.some((c) => c.callId !== undefined && toolRowOpen.get(c.callId) === true);
    const ai = useChatStore((s) => {
      const first = calls[0]?.callId;
      return first === undefined ? undefined : s.toolRunSummaries[chatId]?.[first];
    });
    // The summary names the run it was written for; a run this surface cut
    // differently (a rule drift) gets the count, not a label for other calls.
    const matched = labelForRun(
      ai,
      calls.map((c) => c.callId),
    );
    const aiSummary = matched?.summary ?? null;
    const aiError = matched?.error;
    // No label yet (or it failed): the count of work by kind, from the tool
    // calls alone — never the agent's prose.
    const summary = aiSummary ?? toolRunNarrative(calls);
    // A collapsed run hides its calls, so the unreturned one's own spinner is
    // out of sight: surface the oldest still-open call on the run's row.
    const openCallIds = useChatStore((s) => s.chats[chatId]?.openCallIds);
    const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
    const runningCall = calls.find(
      (c) =>
        c.callId !== undefined &&
        !isQuestionTool(c.tool) &&
        openCallIds?.includes(c.callId) &&
        !entries.some((e) => e.kind === 'tool_result' && e.callId === c.callId),
    );
    // The AI label is a guess written a few calls back and stays vague while a
    // run grows ("Investigating…"), so a chat mid-turn looked stuck. While the
    // run is live, the newest call's own line rides beside it so the row moves.
    const liveCall =
      matched?.live === true || runningCall !== undefined ? calls[calls.length - 1] : undefined;
    const sources = [...new Set(calls.map((c) => toolSource(c.tool)))].join(', ');
    const failedCall = entries.some((e) => e.kind === 'tool_result' && e.toolIsError === true);
    const state: ToolBoxState =
      runningCall !== undefined || matched?.live === true
        ? 'working'
        : aiError !== undefined || failedCall
          ? 'failed'
          : 'done';
    return (
      <ToolDisclosure
        testid="tool-group"
        variant="tool-group"
        defaultOpen={open}
        summary={summary}
        state={state}
        // While the run is live the newest call's own line rides under the
        // label so the row moves; once closed it names where the work came from.
        source={liveCall ? toolCallSummary(liveCall.tool, liveCall.toolArgs, chatNameOf) : sources}
        time={boxTime(calls[0]?.startedAt ?? calls[0]?.at)}
        {...(runningCall ? { runningSince: { at: runningCall.startedAt, turn: turnSince } } : {})}
        {...(rendererFor(runningCall?.tool)?.cancellable && runningCall?.callId
          ? { onCancel: () => requestToolCancel(chatId, runningCall.callId!) }
          : {})}
        {...(aiError !== undefined ? { failedReason: aiError } : {})}
        attrs={{
          'data-count': calls.length,
          'data-summary': aiSummary !== null ? 'ai' : aiError !== undefined ? 'failed' : 'count',
        }}
        detail={
          <div className="tool-group-detail">
            {entries.map((e, i) => {
              // Same call+result folding as the ungrouped path: a result that
              // belongs to the call above it renders inside that call's row,
              // not as a second row (it is skipped when reached).
              if (e.kind === 'tool_call') {
                const paired = pairedResult(entries, i, entries.length);
                return (
                  <ToolCall
                    key={`${e.seq}-${i}`}
                    entry={e}
                    {...(paired ? { result: paired } : {})}
                    chatId={chatId}
                  />
                );
              }
              const prev = entries[i - 1];
              if (prev?.kind === 'tool_call' && prev.callId && prev.callId === e.callId)
                return null;
              return <ToolResult key={`${e.seq}-${i}`} entry={e} />;
            })}
          </div>
        }
      />
    );
  },
  (a, b) =>
    a.chatId === b.chatId &&
    a.entries.length === b.entries.length &&
    a.entries.every((e, i) => e === b.entries[i]),
);
