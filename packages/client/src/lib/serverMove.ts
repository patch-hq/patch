// How a server move reads on a screen (spec/05 § Moving the server), the same on every surface.

import { formatBytes, type ServerMoveRecord, type ServerMoveStep } from '@patch/wire';
import { ApiError } from '../rest/request.js';

export const SERVER_MOVE_STEP_LABEL: Record<ServerMoveStep, string> = {
  install: 'Install the server',
  stop: 'Stop the server',
  copy: 'Copy the data folder',
  start: 'Start it',
  reconnect: 'Reconnect hosts and devices',
};

export const SERVER_MOVE_OLD_COPY =
  'The old computer still has a copy of this server’s data and keys. Delete its data folder once you no longer need it.';

export function serverMoveTitle(move: ServerMoveRecord): string {
  switch (move.state) {
    case 'running':
      return `Moving to ${move.targetName}`;
    case 'done':
      return 'Server moved';
    case 'failed':
      return 'Move failed';
    case 'cancelled':
      return 'Move cancelled';
  }
}

/** How far a step is, for the ones that count something; empty for the rest. */
export function serverMoveFigure(step: ServerMoveStep, move: ServerMoveRecord): string {
  if (step === 'copy' && move.copy) {
    return `${formatBytes(move.copy.bytesDone)} of ${formatBytes(move.copy.bytes)}`;
  }
  if (step === 'reconnect' && move.hosts) {
    return `${move.hosts.reconnected} of ${move.hosts.expected}`;
  }
  return '';
}

/** The copy's progress from 0 to 1 while it is the step under way, else null. */
export function serverMoveCopyFraction(move: ServerMoveRecord): number | null {
  if (move.steps.find((s) => s.step === 'copy')?.status !== 'active') return null;
  return move.copy && move.copy.bytes > 0 ? move.copy.bytesDone / move.copy.bytes : 0;
}

/** The server's own words for a refused move request. */
export function serverMoveRefusal(err: unknown): string {
  const body = err instanceof ApiError ? (err.body as { message?: unknown } | null) : null;
  return typeof body?.message === 'string' ? body.message : (err as Error).message;
}
