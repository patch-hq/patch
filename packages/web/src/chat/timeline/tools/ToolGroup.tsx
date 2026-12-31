import { memo } from 'react';
import { labelForRun, toolSource, turnStartOf } from '@patch/wire';
import { useChatStore } from '@patch/client';
import {
  readFiles,
  toolCallSummary,
  toolRunNarrative,
  type Entry,
  type ToolCall as Call,
} from '@patch/wire/rows';
import {
  ToolDisclosure,
  boxTime,
  toolRowOpen,
  type ToolBoxState,
} from '../../../components/ToolDisclosure.js';
import { chatNameOf, isQuestionTool } from '../timelineShared.js';
import { ReadStrip } from './ReadStrip.js';
import { ToolCall } from './ToolCall.js';

// A run of tool calls and results is one line: the host's AI summary once the run closes, otherwise a count by kind.
export const ToolGroup = memo(
  function ToolGroup({ runs, chatId }: { runs: readonly Call<Entry>[]; chatId: string }) {
    const calls = runs.map((r) => r.call);
    // A run that grew out of a call the user already opened starts open.
    const open = calls.some((c) => c.callId !== undefined && toolRowOpen.get(c.callId) === true);
    const ai = useChatStore((s) => {
      const first = calls[0]?.callId;
      return first === undefined ? undefined : s.toolRunSummaries[chatId]?.[first];
    });
    // The summary names the run it was written for; a run this surface cut differently (a rule drift) gets the count.
    const matched = labelForRun(
      ai,
      calls.map((c) => c.callId),
    );
    const aiSummary = matched?.summary ?? null;
    const aiError = matched?.error;
    // No label yet (or it failed): the count of work by kind, from the tool calls alone — never the agent's prose.
    const summary = aiSummary ?? toolRunNarrative(calls);
    // A collapsed run hides its calls, so the unreturned one's own spinner is out of sight.
    const openCallIds = useChatStore((s) => s.chats[chatId]?.openCallIds);
    const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
    const runningCall = calls.find(
      (c) =>
        c.callId !== undefined &&
        !isQuestionTool(c.tool) &&
        openCallIds?.includes(c.callId) &&
        !runs.some((r) => r.call === c && r.result),
    );
    // The AI label is a guess written a few calls back and stays vague while a run grows ("Investigating…").
    const liveCall =
      matched?.live === true || runningCall !== undefined ? calls[calls.length - 1] : undefined;
    const sources = [...new Set(calls.map((c) => toolSource(c.tool)))].join(', ');
    // Only the latest result decides: an earlier failure the run recovered from is not a warning.
    const failedCall = runs.filter((r) => r.result).at(-1)?.result?.toolIsError === true;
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
        // While the run is live the newest call's own line rides under the label so the row moves.
        source={liveCall ? toolCallSummary(liveCall.tool, liveCall.toolArgs, chatNameOf) : sources}
        time={boxTime(calls[0]?.startedAt)}
        {...(runningCall ? { runningSince: { at: runningCall.startedAt, turn: turnSince } } : {})}
        {...(aiError !== undefined ? { failedReason: aiError } : {})}
        attrs={{
          'data-count': calls.length,
          'data-summary': aiSummary !== null ? 'ai' : aiError !== undefined ? 'failed' : 'count',
        }}
        glance={(expand) => (
          <ReadStrip
            chatId={chatId}
            files={readFiles(
              runs,
              chatId,
              (c) => c.callId !== undefined && openCallIds?.includes(c.callId) === true,
            )}
            onMore={expand}
          />
        )}
        detail={
          <div className="tool-group-detail">
            {runs.map((r) => (
              <ToolCall
                key={r.call.key}
                entry={r.call}
                {...(r.result ? { result: r.result } : {})}
                chatId={chatId}
              />
            ))}
          </div>
        }
      />
    );
  },
  (a, b) =>
    a.chatId === b.chatId &&
    a.runs.length === b.runs.length &&
    a.runs.every((r, i) => r.call === b.runs[i]!.call && r.result === b.runs[i]!.result),
);
