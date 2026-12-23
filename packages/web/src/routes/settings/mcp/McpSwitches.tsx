import type { JSX } from 'react';
import { Toggle } from '../../../components/Toggle.js';

/** The two switches of a row: whether the voice has it, and whether every chat's agent has it. */
export function McpSwitches({
  voice,
  agent,
  voiceTestid,
  agentTestid,
  onVoice,
  onAgent,
  agentDisabled,
}: {
  voice?: boolean;
  agent?: boolean;
  voiceTestid: string;
  agentTestid: string;
  onVoice?: (next: boolean) => void;
  onAgent?: (next: boolean) => void;
  /** The agent switch is shown and cannot be turned on. */
  agentDisabled?: boolean;
}): JSX.Element {
  return (
    <div className="mcp-switches">
      <label className="mcp-switch">
        <span className="set-sub">Voice</span>
        {voice === undefined || !onVoice ? (
          <span className="set-sub">–</span>
        ) : (
          <Toggle checked={voice} testid={voiceTestid} ariaLabel="Voice" onChange={onVoice} />
        )}
      </label>
      <label className="mcp-switch">
        <span className="set-sub">Agent</span>
        {agent === undefined || !onAgent ? (
          <span className="set-sub">–</span>
        ) : (
          <Toggle
            checked={agent}
            testid={agentTestid}
            ariaLabel="Agent"
            disabled={agentDisabled}
            onChange={onAgent}
          />
        )}
      </label>
    </div>
  );
}
