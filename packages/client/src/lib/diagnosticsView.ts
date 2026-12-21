import { connectionPlatform } from '../platform.js';
import type { ConnectionState } from '../stores/presenceStore.js';

export type CheckId = 'credential' | 'server' | 'agent' | 'websocket' | 'protocol';

/** Attempts a never-connected surface gets before the diagnostics screen takes over. */
export const BLOCKING_ATTEMPT_THRESHOLD = 2;

/** The headline for the FIRST failing check, the most upstream cause, naming this surface. */
export function diagnosticsHeadline(id: CheckId): string {
  switch (id) {
    case 'credential':
      return `This ${connectionPlatform().surfaceNoun} isn't paired to your patch account`;
    case 'server':
      return "Can't reach the patch server";
    case 'agent':
      return "Can't reach the agent";
    case 'websocket':
      return 'The live connection is down';
    case 'protocol':
      return 'This surface is older than the agent';
  }
}

/** Whether the diagnostics screen takes over: never connected, and enough attempts have failed. */
export function diagnosticsBlocking(
  p: { connection: ConnectionState; everConnected: boolean; failedAttempts: number },
  closed: boolean,
): boolean {
  return (
    p.connection !== 'connected' &&
    !p.everConnected &&
    p.failedAttempts >= BLOCKING_ATTEMPT_THRESHOLD &&
    !closed
  );
}
