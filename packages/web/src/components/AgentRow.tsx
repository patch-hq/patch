import type { JSX } from 'react';
import { Clock, LoaderCircle, Pause } from 'lucide-react';
import type { AgentEntry, AgentState } from '@patch/wire';
import { openRef } from '../lib/open.js';

const ICON: Record<AgentState, JSX.Element> = {
  working: <LoaderCircle className="status-spinner" size={14} aria-hidden />,
  waiting: <Clock size={14} aria-hidden />,
  paused: <Pause size={14} aria-hidden />,
};

/** One block per agent, in a single row above the composer; a press opens the agent's own chat. */
export function AgentRow({ agents }: { agents: readonly AgentEntry[] }): JSX.Element | null {
  if (agents.length === 0) return null;
  return (
    <div className="agent-row" data-testid="agent-row">
      {agents.map((a) => (
        <button
          key={a.id}
          type="button"
          className={`agent-block ${a.state}`}
          data-testid="agent-block"
          data-state={a.state}
          title={a.label}
          onClick={() => openRef({ kind: 'chat', chatId: a.id })}
        >
          {ICON[a.state]}
          <span>{a.label}</span>
        </button>
      ))}
    </div>
  );
}
