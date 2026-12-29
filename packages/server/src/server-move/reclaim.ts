// The manual way back from a move (`patch-server move --reclaim`): this folder
// runs again, as the server it was. The new server is never asked: if it did
// start, two servers hold the same accounts, and only the person knows which
// one to keep. Once the server was handed over, that person is the machine's administrator.

import { askAdministrator, type AdministratorsFolder } from '../administrator.js';
import { readMarker, transition, writeEnded } from './marker.js';

export function reclaim(
  dataDir: string,
  serverAnswering: boolean,
  now: () => number = Date.now,
  administrator?: AdministratorsFolder,
): string {
  const m = readMarker(dataDir);
  if (m === null) return 'This data folder is not part of a move: there is nothing to reclaim.';
  if (m.role !== 'source') {
    throw new Error(
      `This data folder is the new server of move ${m.moveId}, not the one that moved away. Nothing was changed.`,
    );
  }
  if (serverAnswering) {
    throw new Error(
      `A server is running on this folder (move ${m.moveId}). Cancel the move from its Move screen, or stop the server, then run this again. Nothing was changed.`,
    );
  }
  if (m.state === 'handed-over') askAdministrator(administrator);
  transition(dataDir, null);
  writeEnded(dataDir, {
    moveId: m.moveId,
    state: 'cancelled',
    targetHostId: m.targetHostId,
    targetName: m.targetName,
    steps: [],
    cancellable: false,
    reason: 'Reclaimed from the command line.',
    startedAt: m.at,
    updatedAt: now(),
  });
  return `Reclaimed. Start the server again (systemctl --user start patch-server, or open Patch on a Mac). If ${m.targetName} already started as the new server, stop it first: two servers must not run on the same data.`;
}
