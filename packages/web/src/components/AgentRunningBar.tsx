import type { JSX } from 'react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { compactModelLabel } from '@patch/wire';
import { api } from '../api/rest.js';
import type { DelegateUpdateInfo } from '../stores/chatStore.js';
import { formatElapsed } from '../lib/backgroundTasks.js';
import { ChevronDown, Square, Pause, Play, Bot, MessageSquareShare } from 'lucide-react';
import { useDelegates } from '../lib/delegates.js';

/**
 * A slim pill directly above the composer, same width and corner radius as the
 * input, while any `patch_delegate` subagent of this chat is running. One agent
 * carries its own controls inline; several fold to a count that opens to one
 * row each. Controls: pause or resume, stop, and open as a chat of its own.
 */
export function AgentRunningBar({ chatId }: { chatId: string }): JSX.Element | null {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { running: live, now } = useDelegates(chatId);
  if (live.length === 0) return null;
  // Running time and how long since it last did anything: a stuck child shows
  // a climbing "quiet" figure beside a running clock that keeps going.
  const timing = (d: DelegateUpdateInfo): JSX.Element | null => {
    if (d.paused) return null;
    const quiet = d.lastActivityAt === undefined ? null : Math.max(0, now - d.lastActivityAt);
    return (
      <span className="agent-running-bar-time" data-testid="agent-running-time">
        {formatElapsed(d.since, now)}
        {quiet === null
          ? ''
          : quiet < 10_000
            ? ' · active now'
            : ` · active ${formatElapsed(d.lastActivityAt as number, now)} ago`}
      </span>
    );
  };

  const control = async (
    id: string,
    action: 'pause' | 'resume' | 'stop' | 'spin-off',
  ): Promise<void> => {
    setBusy(id);
    setError(null);
    try {
      const res = await api.delegateControl(chatId, id, action);
      if (action === 'spin-off' && res.spunOffChatId) navigate(`/chats/${res.spunOffChatId}`);
    } catch (e) {
      setError(`Could not ${action.replace('-', ' ')}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const controls = (id: string, d: DelegateUpdateInfo): JSX.Element => {
    const btn = (
      action: 'pause' | 'resume' | 'stop' | 'spin-off',
      label: string,
      icon: JSX.Element,
    ): JSX.Element => (
      <button
        type="button"
        className="agent-running-bar-btn"
        data-testid={`agent-${action}`}
        aria-label={`${label} ${d.label}`}
        title={label}
        disabled={busy === id}
        onClick={() => void control(id, action)}
      >
        {icon}
      </button>
    );
    return (
      <span className="agent-running-bar-controls">
        {d.paused
          ? btn('resume', 'Resume', <Play size={14} aria-hidden />)
          : btn('pause', 'Pause', <Pause size={14} aria-hidden />)}
        {btn('stop', 'Stop', <Square size={14} aria-hidden />)}
        {btn('spin-off', 'Open as its own chat', <MessageSquareShare size={14} aria-hidden />)}
      </span>
    );
  };
  // Glowing orange agent icon; the glow stops while paused.
  const icon = (d: DelegateUpdateInfo): JSX.Element => (
    <Bot
      className={`agent-running-bar-icon${d.paused ? ' agent-running-bar-icon-paused' : ''}`}
      size={16}
      aria-hidden
    />
  );

  const [firstId, first] = live[0] as [string, DelegateUpdateInfo];
  const paused = live.filter(([, d]) => d.paused).length;
  const word = paused === live.length ? 'paused' : 'running';
  const text =
    live.length === 1
      ? `Agent ${word} · ${first.label}${first.model ? ` · ${compactModelLabel(first.model)}` : ''}`
      : `${live.length} agents ${word}${paused > 0 && paused < live.length ? ` (${paused} paused)` : ''}`;
  return (
    <div className="agent-running-bar-wrap" data-testid="agent-running-bar-wrap">
      <div className="agent-running-bar" data-testid="agent-running-bar" role="status">
        {open && live.length > 1
          ? live.map(([id, d]) => (
              <div className="agent-running-bar-row" key={id} data-testid="agent-running-row">
                {icon(d)}
                <span className="agent-running-bar-text">
                  {d.model ? `${d.label} · ${compactModelLabel(d.model)}` : d.label}
                </span>
                {timing(d)}
                {controls(id, d)}
              </div>
            ))
          : null}
        <div className="agent-running-bar-row">
          {open && live.length > 1 ? null : icon(first)}
          <span className="agent-running-bar-text">{text}</span>
          {live.length === 1 ? timing(first) : null}
          {live.length === 1 ? (
            controls(firstId, first)
          ) : (
            <button
              type="button"
              className="agent-running-bar-btn"
              data-testid="agent-running-bar-toggle"
              aria-label={open ? 'Hide agents' : 'Show agents'}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <ChevronDown size={14} aria-hidden className={open ? '' : 'agent-chevron-open'} />
            </button>
          )}
        </div>
        {error ? (
          <div className="agent-running-bar-error" data-testid="agent-running-bar-error">
            {error}
          </div>
        ) : null}
      </div>
    </div>
  );
}
