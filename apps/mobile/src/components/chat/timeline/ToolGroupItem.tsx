import React from 'react';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { CircleAlert } from 'lucide-react-native';
import { ToolBox, type ToolBoxState, boxTime } from '../../ToolBox';
import { ToolCallItem } from './ToolCallItem';
import { ToolResultItem } from './ToolResultBody';
import { View } from 'react-native';
import { labelForRun, toolSource } from '@patch/wire';
import { toolRunNarrative } from '@patch/wire/rows';
import { pairedResult } from '../../../lib/toolSummary';
import { useTheme } from '../../../lib/theme';

// spec/15 § Chat detail — a run of more than one tool call is ONE row narrating the batch; a tap
// mounts the rows it stands in for. Memoised: `entries` is a stable slice, so reference equality is the test.
export const ToolGroupItem = React.memo(function ToolGroupItem({
  entries,
  chatId,
}: {
  entries: ChatEventEntry[];
  chatId: string;
}): React.ReactElement {
  const colors = useTheme();
  const calls = entries.filter((e) => e.kind === 'tool_call');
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
  const failedCall = entries.some((e) => e.kind === 'tool_result' && e.toolIsError === true);
  const state: ToolBoxState =
    matched?.live === true ? 'working' : aiError !== undefined || failedCall ? 'failed' : 'done';
  return (
    <ToolBox
      testID="tool-group"
      state={state}
      summary={summary}
      source={sources}
      time={boxTime(calls[0]?.startedAt ?? calls[0]?.at)}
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
      {entries.map((e, i) => {
        // A result that belongs to the call right above it renders inside that call's row.
        if (e.kind === 'tool_call') {
          const result = pairedResult(entries, i);
          return <ToolCallItem key={`${e.seq}-${i}`} chatId={chatId} entry={e} result={result} />;
        }
        const prev = entries[i - 1];
        if (prev?.kind === 'tool_call' && prev.callId && prev.callId === e.callId) return null;
        return <ToolResultItem key={`${e.seq}-${i}`} entry={e} />;
      })}
    </ToolBox>
  );
});
