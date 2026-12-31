import React from 'react';
import { isTurnOpen, useChatStore } from '@patch/client';
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react-native';
import { InToolGroup, StateGlyph, type ToolBoxState, boxTime } from '../../ToolBox';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { ReadStrip } from './ReadStrip';
import { ToolCallItem } from './ToolCallItem';
import { View } from 'react-native';
import { labelForRun, toolSource } from '@patch/wire';
import { readFiles, toolRunNarrative, type ToolCall } from '@patch/wire/rows';
import type { LoggedPlacedEntry } from '../../../lib/transcriptRows';
import { space, useTheme } from '../../../lib/theme';

/**
 * A run of more than one tool call is ONE group: a narrating header row, and a row per call once it
 * is opened (the calls are only mounted then). Memoised: `calls` is the row's own array, so reference
 * equality is the test.
 */
export const ToolGroupItem = React.memo(function ToolGroupItem({
  calls: runCalls,
  chatId,
}: {
  calls: readonly ToolCall<LoggedPlacedEntry>[];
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
  const failedCall = runCalls.some((c) => c.result?.toolIsError === true);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId) || undefined;
  const turnOpen = useChatStore((s) => isTurnOpen(s.chats[chatId]));
  // A call still waiting for its result is in progress while the turn is open, not done.
  const inFlight = turnOpen && runCalls.some((c) => c.result === undefined);
  const state: ToolBoxState =
    matched?.live === true || inFlight
      ? 'working'
      : aiError !== undefined || failedCall
        ? 'failed'
        : 'done';
  const [open, setOpen] = React.useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const sources = [...new Set(calls.map((c) => toolSource(c.tool)))].join(', ');
  return (
    <InToolGroup.Provider value>
      <Group testID="tool-group" style={{ marginBottom: space.sm }}>
        <View>
          <Row
            dense
            testID="tool-group-summary"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`${summary} — tap to ${open ? 'collapse' : 'expand'}`}
            onPress={() => setOpen((v) => !v)}
            title={summary}
            subtitle={sources}
            subtitleTestID="tool-source"
            leading={<StateGlyph state={state} />}
            right={
              <>
                {aiError !== undefined ? (
                  <View
                    testID="tool-group-summary-failed"
                    accessibilityLabel={`Summary failed: ${aiError}`}
                  >
                    <CircleAlert size={16} color={colors.red} />
                  </View>
                ) : null}
                <StateChip tone="quiet" testID="tool-time">
                  {boxTime(calls[0]?.startedAt) ?? ''}
                </StateChip>
                <Chevron size={16} color={colors.ink3} />
              </>
            }
          />
          {open ? null : (
            <ReadStrip
              hostId={hostId}
              files={readFiles(runCalls, chatId, () => turnOpen)}
              onMore={() => setOpen(true)}
            />
          )}
        </View>
        {open
          ? runCalls.map(({ call, result }) => (
              <ToolCallItem key={call.key} chatId={chatId} entry={call} result={result} />
            ))
          : null}
      </Group>
    </InToolGroup.Provider>
  );
});
