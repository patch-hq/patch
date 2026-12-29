// What a process is started with and cannot be changed without a new one.

import { createHash } from 'node:crypto';

/**
 * The control-socket contract this build's tools server speaks (spec/02 § Control IPC): 2 authenticates as its
 * chat with a per-chat token; 1 held the host's local key and named its chat in each request.
 * 3 speaks the same and starts the agent with the hook that keeps it from the host's keys, so a process
 * started before that is replaced at its chat's next message.
 * 4 speaks the same, and what a restricted turn starts holds a token that says so.
 * 5 speaks the same, and an ACP agent has only ever been allowed one call at a time and kept in its asking mode.
 * 6 speaks the same; claude has the hook that keeps out what changes in a held folder, and every agent is under
 * a runner that takes input from its host alone.
 */
export const CONTROL_CONTRACT = 6;

export interface SessionSpec {
  cwd: string;
  accountId: string;
  disabledTools: readonly string[];
  systemPrompt: string | undefined;
  /** The provider session this process resumes, or the fork it starts from. */
  resumeSessionId: string | undefined;
  fork: { throughNativeId: string | null } | undefined;
  settingSources: readonly string[] | undefined;
  effort: string | undefined;
  /** The agent a provider that hosts several runs the chat on. */
  agent?: string | undefined;
  /** It runs restricted turns: its token says so, for it and whatever it leaves running. Undefined, not known, matches neither. */
  restricted: boolean | undefined;
  /** The control-socket contract the process's tools server was started speaking. */
  controlContract: number;
}

/** The same spec always hashes the same; a change to any field changes it. */
export function specHash(spec: SessionSpec): string {
  const canonical = JSON.stringify([
    spec.cwd,
    spec.accountId,
    [...spec.disabledTools].sort(),
    spec.systemPrompt ?? null,
    spec.resumeSessionId ?? null,
    spec.fork ?? null,
    spec.settingSources === undefined ? null : [...spec.settingSources].sort(),
    spec.effort ?? null,
    spec.agent ?? null,
    spec.restricted,
    spec.controlContract,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
