import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { Daemon } from '../../src/chatRunner.js';
import { daemonFrames, type DaemonFrameServices } from '../../src/link/daemonFrames.js';
import type { Handler } from '../../src/link/router.js';

const unwired = (what: string) => (): never => {
  throw new Error(`${what} is not wired in this test`);
};

/** Runs one frame through the daemon frames the way the link does. A service the test does not supply throws when used. */
export async function handleServerEvent(
  event: WireEvent,
  daemon: Daemon,
  send: (e: WireEvent) => void,
  logger: Logger,
  services: Partial<DaemonFrameServices> = {},
): Promise<void> {
  const frames = daemonFrames({
    daemon,
    logger,
    buildAccountReport: unwired('buildAccountReport'),
    heldAccounts: unwired('heldAccounts'),
    peekFromServer: unwired('peekFromServer'),
    meetings: new Proxy({} as DaemonFrameServices['meetings'], {
      get: () => {
        throw new Error('meeting mode is not available on this host');
      },
    }),
    speechSetUp: () => true,
    ...services,
  });
  await (frames[event.type] as Handler | undefined)?.(event, send);
}
