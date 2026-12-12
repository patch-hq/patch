// What stopping a chat kills beyond its own turn, in words. Stop also stops the
// chat's running sub-agents (spec/06 § Cross-chat tools), so web and phone ask
// before doing it; both read the wording from here.

export interface StopWarning {
  title: string;
  message: string;
}

/** The confirmation Stop needs, or null when it kills nothing but the turn. `null` agents is unknown, so no warning. */
export function stopWarning(runningAgents: number | null | undefined): StopWarning | null {
  if (!runningAgents) return null;
  const agents = `${runningAgents} running sub-agent${runningAgents === 1 ? '' : 's'}`;
  return { title: 'Stop this chat?', message: `Stopping also kills ${agents}.` };
}
