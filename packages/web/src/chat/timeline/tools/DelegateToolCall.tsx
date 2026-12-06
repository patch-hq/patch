import type { JSX } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useChatStore } from '../../../stores/chatStore.js';
import { api } from '../../../api/rest.js';
import type { ChatEventEntry, DelegateUpdateInfo } from '../../../stores/chatStore.js';
import { Markdown } from '../../../components/Markdown.js';
import { ToolDisclosure } from '../../../components/ToolDisclosure.js';
import { delegateAckPayload } from './jobAcks.js';
import { ToolFields } from './toolResult.js';
import {
  DELEGATE_STATUS_LABEL,
  NO_DELEGATES,
  liveDelegateForCall,
} from '../../../lib/delegates.js';

/**
 * spec/14 § Main chat panel — Delegate tool row: a `patch_delegate` call
 * is a collapsible row INSIDE the parent transcript. It carries a live status pill
 * — sourced from `chat.delegate_update`, keyed by the subagent's own chatId
 * (the `id` its own tool result returns) — and a trailing "Open transcript"
 * link, because the subagent is never a chat this surface can open the
 * ordinary way (spec/04 § Chats and folders — Subagent). Until the result
 * lands (a near-instant gap — `patch_delegate` acks synchronously) there is
 * no id to key anything on, so it falls back to the ordinary disclosure row
 * rather than showing a pill with nothing behind it.
 */
export function DelegateToolCall({
  chatId,
  args,
  result,
  summary,
  time,
}: {
  chatId: string;
  args: Record<string, unknown>;
  result?: ChatEventEntry;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  const resultAck = delegateAckPayload(result?.toolResult);
  // A waiting `patch_agent` (the default) returns nothing until the child
  // settles, so a RUNNING child has no ack yet: find it in the live updates by
  // the label the host gave it (the title, else the start of the prompt).
  const updates = useChatStore((s) => s.delegateUpdates[chatId]);
  const ack = resultAck ?? (result ? null : liveDelegateForCall(updates ?? NO_DELEGATES, args));
  const live = ack ? updates?.[ack.id] : undefined;

  if (!ack) {
    return (
      <ToolDisclosure
        testid="tool-call"
        state={result ? 'done' : 'working'}
        summary={summary}
        source="Agents"
        time={time}
        detail={
          <>
            <ToolFields value={args} />
            {result ? (
              <div className="tool-result-inline" data-testid="tool-call-result">
                <ToolFields value={result.toolResult} />
              </div>
            ) : null}
          </>
        }
      />
    );
  }

  const status = live?.status ?? 'running';
  // Once the call has its result the card records the spawn and nothing more:
  // later runs of the same child (a follow-up) must not re-colour it. The
  // child's current state lives in the Agents bar.
  const spawned = resultAck !== null;
  const stateLabel = spawned ? 'Started' : DELEGATE_STATUS_LABEL[status];

  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-delegate"
      state={
        !spawned && (status === 'running' || status === 'awaiting-permission')
          ? 'working'
          : status === 'failed' && !spawned
            ? 'failed'
            : 'done'
      }
      summary={summary}
      source={`Agents · ${stateLabel}`}
      time={time}
      attrs={{ 'data-delegate': 'true', 'data-agent-spawn-id': ack.id }}
      detail={<DelegateTranscript parentId={chatId} delegateId={ack.id} status={status} />}
    />
  );
}

interface DelegateHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * The read-only transcript a Delegate tool row's "Open transcript" opens
 * (spec/14 § Main chat panel — Delegate tool row): the subagent's own
 * message exchange, no composer, no tool calls, no permission cards — a
 * transcript, not a second chat window. Polls while the subagent is still
 * going, the same way the Side threads panel polls a running branch, since
 * nothing broadcasts a subagent's own traffic to this surface.
 */
export function DelegateTranscript({
  parentId,
  delegateId,
  status,
}: {
  parentId: string;
  delegateId: string;
  status: DelegateUpdateInfo['status'];
}): JSX.Element {
  const live = status === 'running' || status === 'awaiting-permission';
  const qc = useQueryClient();
  const queryKey = ['delegate-history', parentId, delegateId];
  const { data, isLoading, error } = useQuery({
    queryKey,
    // Each poll asks only for events after the last one held, and appends.
    queryFn: async () => {
      const held = qc.getQueryData<{ events: Array<Record<string, unknown>> }>(queryKey)?.events;
      const last = held?.length ? (held[held.length - 1] as { seq: number }).seq : undefined;
      try {
        const r =
          last === undefined
            ? await api.getDelegateHistory(parentId, delegateId)
            : await api.getDelegateHistory(parentId, delegateId, last + 1);
        return { events: [...(held ?? []), ...r.events] };
      } catch (err) {
        console.error('delegate transcript load failed', { parentId, delegateId }, err);
        throw err;
      }
    },
    refetchInterval: live ? 2000 : false,
    // A failed pull can already have sat out the server's 5s host timeout;
    // the app-wide retry would double that "Loading…" before the error shows.
    retry: false,
  });
  const events = (data?.events ?? []) as unknown as DelegateHistoryEvent[];

  return (
    <div className="delegate-transcript-stream" data-testid="delegate-transcript-stream">
      {isLoading ? <div className="delegate-transcript-loading">Loading…</div> : null}
      {error ? <div className="delegate-transcript-error">Couldn't load transcript.</div> : null}
      {events.map((e) => (
        <div key={e.seq} className={`msg msg-${e.role}`} data-testid="delegate-transcript-msg">
          <div className="content md">
            <Markdown content={e.content} />
          </div>
        </div>
      ))}
    </div>
  );
}
