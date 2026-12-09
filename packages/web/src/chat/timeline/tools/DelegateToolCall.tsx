import type { JSX } from 'react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageSquareShare, Pause, Play, Square } from 'lucide-react';
import { api } from '../../../api/rest.js';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { DelegateTranscript } from '../../../components/DelegateTranscript.js';
import { ToolDisclosure } from '../../../components/ToolDisclosure.js';
import { delegateAckPayload } from './jobAcks.js';
import { ToolFields } from './toolResult.js';
import { STATUS_LABEL, isLive } from '@patch/wire';
import { useRunningAgent, type RunningAgent } from '../../../lib/running.js';

type DelegateAction = 'pause' | 'resume' | 'stop' | 'spin-off';

/** Pause / stop / open-as-chat for a running delegate, drawn on its card. */
function DelegateControls({
  chatId,
  delegateId,
  delegate,
}: {
  chatId: string;
  delegateId: string;
  delegate: RunningAgent;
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
        {delegate.status === 'paused'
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
  callId,
  args,
  result,
  summary,
  time,
}: {
  chatId: string;
  callId?: string;
  args: Record<string, unknown>;
  result?: ChatEventEntry;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  const resultAck = delegateAckPayload(result?.toolResult);
  // A waiting `patch_agent` returns nothing until the child settles, so while it runs the list is the only place its id is.
  const live = useRunningAgent(chatId, (a) =>
    resultAck ? a.id === resultAck.id : callId !== undefined && a.callId === callId,
  );
  const ack = resultAck ?? (live ? { id: live.id, label: live.label } : null);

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
  // A waiting call that has returned only records the spawn, unless the agent is still live.
  const running = live !== undefined ? isLive(live) : resultAck === null;
  const stateLabel = running
    ? STATUS_LABEL[status]
    : resultAck !== null
      ? 'Started'
      : STATUS_LABEL[status];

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
      detail={
        <DelegateTranscript
          parentId={chatId}
          delegateId={ack.id}
          activity={live ? `${live.status}:${live.lastActivityAt ?? ''}` : undefined}
        />
      }
    />
  );
}
