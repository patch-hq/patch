import type { JSX } from 'react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareShare, Pause, Play, Square } from 'lucide-react';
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
  isLiveDelegate,
  liveDelegateForCall,
} from '../../../lib/delegates.js';

type DelegateAction = 'pause' | 'resume' | 'stop' | 'spin-off';

/** Pause / stop / open-as-chat for a running delegate, drawn on its card. */
function DelegateControls({
  chatId,
  delegateId,
  delegate,
}: {
  chatId: string;
  delegateId: string;
  delegate: DelegateUpdateInfo;
}): JSX.Element {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: DelegateAction): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.delegateControl(chatId, delegateId, action);
      if (action === 'spin-off' && res.spunOffChatId) navigate(`/chats/${res.spunOffChatId}`);
    } catch (e) {
      setError(`Could not ${action.replace('-', ' ')}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const btn = (action: DelegateAction, label: string, icon: JSX.Element): JSX.Element => (
    <button
      type="button"
      className="delegate-action"
      data-testid={`agent-${action}`}
      aria-label={`${label} ${delegate.label}`}
      title={label}
      disabled={busy}
      onClick={() => void run(action)}
    >
      {icon}
    </button>
  );
  return (
    <>
      <div className="delegate-actions">
        {delegate.paused
          ? btn('resume', 'Resume', <Play size={14} aria-hidden />)
          : btn('pause', 'Pause', <Pause size={14} aria-hidden />)}
        {btn('stop', 'Stop', <Square size={14} aria-hidden />)}
        {btn('spin-off', 'Open as its own chat', <MessageSquareShare size={14} aria-hidden />)}
      </div>
      {error ? (
        <div className="delegate-action-error" data-testid="delegate-action-error">
          {error}
        </div>
      ) : null}
    </>
  );
}

/** Delegate tool row: a `patch_delegate` call is a collapsible row INSIDE the parent transcript. */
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
  // A waiting `patch_agent` (the default) returns nothing until the child settles, so a RUNNING child has no ack yet.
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
  // A waiting call that has returned only records the spawn, unless the delegate is still live.
  const running = live !== undefined ? isLiveDelegate(live) : resultAck === null;
  const stateLabel = running
    ? live?.paused
      ? 'Paused'
      : DELEGATE_STATUS_LABEL[status]
    : resultAck !== null
      ? 'Started'
      : DELEGATE_STATUS_LABEL[status];

  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-delegate"
      state={running ? 'working' : status === 'failed' && resultAck === null ? 'failed' : 'done'}
      summary={summary}
      source={`Agents · ${stateLabel}`}
      time={time}
      attrs={{ 'data-delegate': 'true', 'data-agent-spawn-id': ack.id }}
      extra={
        running && live ? (
          <DelegateControls chatId={chatId} delegateId={ack.id} delegate={live} />
        ) : undefined
      }
      detail={<DelegateTranscript parentId={chatId} delegateId={ack.id} status={status} />}
    />
  );
}

interface DelegateHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/** The read-only transcript a Delegate tool row's "Open transcript" opens. */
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
    // A failed pull can already have sat out the server's 5s host timeout.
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
