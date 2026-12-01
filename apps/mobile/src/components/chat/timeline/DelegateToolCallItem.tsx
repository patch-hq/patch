import React from 'react';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { DELEGATE_STATUS_LABEL } from '../../../lib/delegateStatus';
import { DelegateTranscript } from '../../DelegateTranscript';
import { ToolBox, boxTime } from '../../ToolBox';
import { ToolCodeText } from './toolParts';
import { delegateAckPayload, liveDelegateForCall } from './helpers';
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
  // A waiting `patch_agent` returns nothing until the child settles, so a
  // RUNNING child has no ack yet: find it in the live updates by its label.
  const updates = useChatStore((s) => s.delegateUpdates[chatId]);
  const ack =
    resultAck ??
    (result
      ? null
      : liveDelegateForCall(updates ?? {}, (entry.toolArgs ?? {}) as Record<string, unknown>));
  const live = ack ? updates?.[ack.id] : undefined;
  const time = boxTime(entry.startedAt ?? entry.at);

  if (!ack) {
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
  // With the call's result in, the card records the spawn only: a later run of
  // the same child must not re-colour it (the Agents bar carries live state).
  const spawned = resultAck !== null;
  const stateLabel = spawned ? 'Started' : DELEGATE_STATUS_LABEL[status];
  return (
    <ToolBox
      testID="delegate-tool-call"
      state={
        !spawned && (status === 'running' || status === 'awaiting-permission')
          ? 'working'
          : !spawned && status === 'failed'
            ? 'failed'
            : 'done'
      }
      summary={toolCallSummary(entry.tool, entry.toolArgs, undefined, true)}
      source={`Agents · ${stateLabel}`}
      time={time}
    >
      <DelegateTranscript chatId={chatId} delegateId={ack.id} />
    </ToolBox>
  );
}
