// Terminal sessions, host searches and job runs, each bound to the surface that last drove it; a restarted host adopts survivors.

import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatTokenFor } from '../control/caller.js';
import type { FolderRegistry } from '../folders.js';
import type { HostLifecycle } from '../hostLifecycle.js';
import { HostSearchManager } from '../hostSearch/index.js';
import { JobRuns } from '../jobExec.js';
import { TerminalSessions } from '../terminal.js';
import { type FrameTable, rows } from './router.js';

export interface SessionsDeps {
  patchHome: string;
  chatTokenSecret: Buffer;
  logger: Logger;
  lifecycle: HostLifecycle;
  /** Read at use: the registry is built after the link. */
  folderRegistry: () => Pick<FolderRegistry, 'list'>;
  send: (event: WireEvent) => void;
  chatTokenFor: ChatTokenFor;
}

export function createSessions(d: SessionsDeps) {
  const { logger } = d;
  let terminalSend: ((event: WireEvent) => void) | undefined;
  let searchSend: ((event: WireEvent) => void) | undefined;

  const terminals = new TerminalSessions({
    runDir: join(d.patchHome, 'terminals'),
    secret: d.chatTokenSecret,
    // A session with no folder starts in the first published project root that exists, where a clone is going.
    defaultCwd: () =>
      d
        .folderRegistry()
        .list()
        .find((f) => {
          try {
            return statSync(f).isDirectory();
          } catch {
            return false;
          }
        }),
    emit: (event) => (terminalSend ?? d.send)(event),
    logger,
  });
  d.lifecycle.own('terminals', 'edges', () => terminals.shutdown());

  // Detached and persisted, so a restarted host picks them up and reports them.
  const jobRuns = new JobRuns({
    runDir: join(d.patchHome, 'job-runs'),
    emit: d.send,
    chatTokenFor: d.chatTokenFor,
    logger: logger.child({ component: 'job-runs' }),
  });
  d.lifecycle.own('script runs', 'work', () => jobRuns.dispose());

  const search = new HostSearchManager({
    emit: (event) => searchSend?.(event),
    logger,
    projects: () => d.folderRegistry().list(),
  });
  d.lifecycle.own('host searches', 'work', () => search.cancelAll());

  const frames: FrameTable = {
    ...rows(
      [
        'patch.terminal.open',
        'patch.terminal.input',
        'patch.terminal.signal',
        'patch.terminal.close',
        'patch.terminal.resize',
      ],
      (event, sender) => {
        // `forSurfaceId` is echoed onto every frame so output reaches the driving surface.
        terminalSend = sender;
        terminals.handle(event);
      },
    ),
    ...rows(
      ['patch.host_search.request', 'patch.host_search.cancel', 'patch.host_search.close'],
      (event, sender) => {
        searchSend = sender;
        search.handle(event);
      },
    ),
    'job.exec_request': (event) => jobRuns.start(event),
  };

  return {
    frames,
    /** Pick up what a previous host left running: script runs, and terminals reattached. */
    adopt(): void {
      try {
        const n = jobRuns.adopt();
        if (n > 0) logger.info({ runs: n }, 'patch-daemon: picked up running script jobs');
      } catch (err) {
        logger.error({ err }, 'patch-daemon: could not pick up running script jobs');
      }
      terminals.adopt().then(
        (n) => {
          if (n > 0) logger.info({ terminals: n }, 'patch-daemon: reattached terminals');
        },
        (err) => logger.error({ err }, 'patch-daemon: terminal reattach failed'),
      );
    },
  };
}
