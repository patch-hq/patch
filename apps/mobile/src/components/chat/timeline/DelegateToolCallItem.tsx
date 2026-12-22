import React from 'react';
import { type ChatEventEntry } from '@patch/client';
import { STATUS_LABEL, isLive } from '@patch/wire';
import { useAgent, useAgentForCall } from '../../../stores/running';
import { useRouter, type Href } from 'expo-router';
import { Text } from 'react-native';
import { typography, useTheme } from '../../../lib/theme';
import { ToolBox, boxTime } from '../../ToolBox';
import { ToolCodeText } from './toolParts';
import { delegateAckPayload } from './helpers';
import { toolCallSummary } from '@patch/wire/rows';

/**
 * spec/15 § Chat detail — Delegate tool row: a live status pill on a collapsible row that opens the
 * subagent's own chat. Before the ack lands there is no id to key on, so the ordinary collapsed row shows.
 */
export function DelegateToolCallItem({
  chatId,
  entry,
  result,
}: {
  chatId: string;
  entry: ChatEventEntry;
  result?: ChatEventEntry;
}): React.ReactElement {
  const resultAck = delegateAckPayload(result?.toolResult);
  // A waiting `patch_agent` has no ack until the child settles; its child carries the call's id.
  const byCall = useAgentForCall(chatId, entry.callId ?? '');
  const ackId = resultAck?.id ?? (result ? undefined : byCall?.id);
  const live = useAgent(chatId, ackId ?? '');
  const router = useRouter();
  const colors = useTheme();
  const time = boxTime(entry.startedAt);

  if (ackId === undefined) {
    return (
      <ToolBox
        testID="tool-call"
        state={result ? 'done' : 'working'}
        summary={toolCallSummary(entry.tool, entry.toolArgs, undefined, result !== undefined)}
        source="Agents"
        time={time}
      >
        <ToolCodeText value={entry.toolArgs} />
      </ToolBox>
    );
  }

  const status = live?.status ?? 'running';
  const working = live === undefined || isLive(live);
  // With the call's result in, the card records the spawn only: a later run of
  // the same child must not re-colour it (the Agents bar carries live state).
  const spawned = resultAck !== null;
  const stateLabel = spawned ? 'Started' : STATUS_LABEL[status];
  return (
    <ToolBox
      testID="delegate-tool-call"
      state={!spawned && working ? 'working' : !spawned && status === 'failed' ? 'failed' : 'done'}
      summary={toolCallSummary(entry.tool, entry.toolArgs, undefined, true)}
      source={`Agents · ${stateLabel}`}
      time={time}
    >
      <Text
        testID="agent-open"
        style={{ ...typography.meta, color: colors.ink }}
        onPress={() => router.push(`/chats/${ackId}` as Href)}
      >
        Open agent chat
      </Text>
    </ToolBox>
  );
}
