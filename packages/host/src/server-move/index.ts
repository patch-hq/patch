// A host that can take a server over (spec/11 § Moving the server): the frames
// the server sends it, and the move they start.

import { join } from 'node:path';
import type { Logger } from 'pino';
import type { FrameTable } from '../link/router.js';
import { VERSION } from '../version.js';
import { createServerCall } from './call.js';
import type { ServerEndpoint } from './endpoint.js';
import { createServerInstaller } from './installer.js';
import { ServerMover, type ServerInstaller } from './mover.js';

export interface ServerMoveDeps {
  hostId: string;
  hostName: string;
  patchHome: string;
  authHeaders: () => Record<string, string>;
  endpoint: ServerEndpoint;
  logger: Logger;
  /** Where a server taken over is installed; `~/.patch-server` unless told otherwise. */
  home: string;
  /** Replaced in tests, which start no real service. */
  installer?: ServerInstaller;
  fetchImpl?: typeof fetch;
}

export function createServerMove(d: ServerMoveDeps): { mover: ServerMover; frames: FrameTable } {
  const base = (): string => d.endpoint.http();
  const mover = new ServerMover({
    hostId: d.hostId,
    hostName: d.hostName,
    patchHome: d.patchHome,
    home: d.home,
    logger: d.logger,
    call: createServerCall({
      base,
      authHeaders: d.authHeaders,
      ...(d.fetchImpl ? { fetchImpl: d.fetchImpl } : {}),
    }),
    installer:
      d.installer ??
      createServerInstaller({
        base,
        version: VERSION,
        ...(d.fetchImpl ? { fetchImpl: d.fetchImpl } : {}),
      }),
  });
  return {
    mover,
    frames: {
      'server.move.start': (event) => {
        void mover.run(event.moveId);
      },
      'server.endpoint': (event) =>
        d.endpoint.repoint(event.relay).catch((err: unknown) => {
          d.logger.error({ err }, 'server move: could not dial the server through its relay');
        }),
    },
  };
}

export const defaultServerHome = (userHome: string): string => join(userHome, '.patch-server');
