import React from 'react';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { isLiveStatus, useAgent, useAgentForCall } from '../../../stores/running';
import { DELEGATE_STATUS_LABEL } from '../../../lib/delegateStatus';
import { DelegateTranscript } from '../../DelegateTranscript';
import { ToolBox, boxTime } from '../../ToolBox';
import { ToolCodeText } from './toolParts';
import { delegateAckPayload } from './helpers';
import { toolCallSummary } from '../../../lib/toolSummary';

/**
 * spec/15 § Chat detail — Delegate tool row: a live status pill on a collapsible row that expands the
 * subagent's read-only transcript inline. Before the ack lands there is no id to key on, so the
 * ordinary collapsed row shows.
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
  const time = boxTime(entry.startedAt ?? entry.at);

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
  const working = isLiveStatus(status);
  // With the call's result in, the card records the spawn only: a later run of
  // the same child must not re-colour it (the Agents bar carries live state).
  const spawned = resultAck !== null;
  const stateLabel = spawned ? 'Started' : DELEGATE_STATUS_LABEL[status];
  return (
    <ToolBox
      testID="delegate-tool-call"
      state={!spawned && working ? 'working' : !spawned && status === 'failed' ? 'failed' : 'done'}
      summary={toolCallSummary(entry.tool, entry.toolArgs, undefined, true)}
      source={`Agents · ${stateLabel}`}
      time={time}
    >
      <DelegateTranscript chatId={chatId} delegateId={ackId} />
    </ToolBox>
  );
}
