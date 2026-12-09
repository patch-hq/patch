import React from 'react';
import { useChatStore } from '../../../stores/chatStore';
import { CircleAlert } from 'lucide-react-native';
import { ToolBox, type ToolBoxState, boxTime } from '../../ToolBox';
import { ToolCallItem } from './ToolCallItem';
import { View } from 'react-native';
import { labelForRun, toolSource } from '@patch/wire';
import { toolRunNarrative, type ToolCall } from '@patch/wire/rows';
import type { PlacedEntry } from '../../../lib/transcriptRows';
import { isTurnOpen } from '../../../stores/types';
import { useTheme } from '../../../lib/theme';

// spec/15 § Chat detail — a run of more than one tool call is ONE row narrating the batch; a tap
// mounts the rows it stands in for. Memoised: `calls` is the row's own array, so reference equality is the test.
export const ToolGroupItem = React.memo(function ToolGroupItem({
  calls: runCalls,
  chatId,
}: {
  calls: readonly ToolCall<PlacedEntry>[];
  chatId: string;
}): React.ReactElement {
  const colors = useTheme();
  const calls = runCalls.map((c) => c.call);
  // The host's AI label for this run once it has closed (spec/14 § Tool
  // runs); until then, or when it failed, the count of the work by kind.
  const ai = useChatStore((s) => {
    const first = calls[0]?.callId;
    return first === undefined ? undefined : s.toolRunSummaries[chatId]?.[first];
  });
  const matched = labelForRun(
    ai,
    calls.map((c) => c.callId),
  );
  const aiError = matched?.error;
  const summary = matched?.summary ?? toolRunNarrative(calls);
  const sources = [...new Set(calls.map((c) => toolSource(c.tool)))].join(', ');
  const failedCall = runCalls.some((c) => c.result?.toolIsError === true);
  const turnOpen = useChatStore((s) => isTurnOpen(s.chats[chatId]));
  // A call still waiting for its result is in progress while the turn is open, not done.
  const inFlight = turnOpen && runCalls.some((c) => c.result === undefined);
  const state: ToolBoxState =
    matched?.live === true || inFlight
      ? 'working'
      : aiError !== undefined || failedCall
        ? 'failed'
        : 'done';
  return (
    <ToolBox
      testID="tool-group"
      state={state}
      summary={summary}
      source={sources}
      time={boxTime(calls[0]?.startedAt)}
      {...(aiError !== undefined
        ? {
            right: (
              <View
                testID="tool-group-summary-failed"
                accessibilityLabel={`Summary failed: ${aiError}`}
              >
                <CircleAlert size={16} color={colors.red} />
              </View>
            ),
          }
        : {})}
    >
      {runCalls.map(({ call, result }) => (
        <ToolCallItem key={call.key} chatId={chatId} entry={call} result={result} />
      ))}
    </ToolBox>
  );
});
