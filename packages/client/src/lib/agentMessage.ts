/** The label on an agent-message card: who it went to, or that it came back. */
export function agentMessageLabel(direction: 'sent' | 'from', extraTargets: number): string {
  if (extraTargets > 0) return `Sent to ${extraTargets + 1} agents:`;
  return direction === 'sent' ? 'Sent to' : 'From';
}
