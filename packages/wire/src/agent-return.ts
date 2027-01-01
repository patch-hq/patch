// A `patch_agent` / `patch_delegate` child finishing in the background. The host
// delivers its reply into the parent as a machine turn; this is the one wording
// the parent agent reads. Surfaces draw the turn from its `agent_returned` line.

export interface AgentReturn {
  /** The child agent's short title. */
  title: string;
  /** The child's chat id — the spawn tool row it belongs to. */
  id: string;
  reply: string;
}

export function formatAgentReturn(title: string, id: string, reply: string): string {
  return `[from ${title}; agent ${id}] ${reply}`;
}
