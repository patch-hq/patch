// One graceful stop, from a signal or `POST /stop`, with a deadline after which the process exits anyway.

import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { BootInfra } from './bootInfra.js';
import type { Daemon } from './chatRunner.js';
import { detachDurableTurns } from './durableTurn.js';
import type { HomeLock } from './homeLock.js';
import type { HostLifecycle } from './hostLifecycle.js';
import { signalContext } from './runDiag.js';
import { SHUTDOWN_DEADLINE_MS, shutdownThenExit } from './shutdownDeadline.js';

export interface HostShutdownDeps {
  hostId: string;
  logger: Logger;
  lifecycle: HostLifecycle;
  homeLock: HomeLock;
  daemon: Pick<Daemon, 'beginShutdown' | 'events' | 'startup'>;
  send: (event: WireEvent) => void;
  /** Whether this stop is an update's own restart. */
  updating: () => boolean;
  /** Stops what samples the host, before turns are let go. */
  stopHealth: () => void;
  /** Records why the host is stopping, and the chat that asked for it. */
  noteShutdown: BootInfra['noteShutdown'];
  /** Marks the stop finished, after everything the host owed the server is on disk. */
  noteFinished: () => void;
  /** Last, once everything above has closed. */
  dispose: () => void;
}

export function installShutdown(d: HostShutdownDeps) {
  const { logger, daemon } = d;
  const shutdown = async (): Promise<void> => {
    // Every stop is one the host chose: the server shows its chats as restarting, not offline.
    d.send({
      type: 'host.restarting',
      hostId: d.hostId,
      reason: d.updating() ? 'update' : 'restart',
    });
    d.stopHealth();
    daemon.beginShutdown();
    const detached = detachDurableTurns();
    if (detached > 0) logger.info({ turns: detached }, 'patch-daemon: left turns running');
    d.homeLock.release();
    logger.info('patch-daemon: shutting down');
    const began = Date.now();
    // Everything the history log was told is on disk before the process goes.
    let flushed = true;
    try {
      daemon.events.flush();
    } catch (err) {
      flushed = false;
      logger.error({ err }, 'patch-daemon: history log flush failed on shutdown');
    }
    // The live-chats list names only chats that still have work, so the next start loads only those.
    try {
      daemon.startup.trimLiveChats();
    } catch (err) {
      logger.error({ err }, 'patch-daemon: live-chats list trim failed on shutdown');
    }
    // Everything else closes in the order its stages name (hostLifecycle.ts), each within its own budget.
    const closed = await d.lifecycle.close();
    logger.info({ ms: Date.now() - began }, 'patch-daemon: shutdown steps finished');
    // A step that failed or was abandoned may have left something unwritten: the next start offers the tails again.
    if (flushed && closed) d.noteFinished();
    d.dispose();
  };
  const stop = (): void =>
    shutdownThenExit(shutdown, {
      exit: (code) => process.exit(code),
      onDeadline: () =>
        logger.error(
          { deadlineMs: SHUTDOWN_DEADLINE_MS },
          'patch-daemon: graceful shutdown overran its deadline — exiting anyway',
        ),
    });
  const onSignal = (sig: NodeJS.Signals): void => {
    d.noteShutdown(sig, 'signal received', signalContext());
    stop();
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));
  return {
    shutdown,
    /** `POST /stop` on the control socket (the CLI or a host surface). */
    requestStop(askedBy?: string): void {
      d.noteShutdown(
        'control-stop',
        'POST /stop on the control socket (patch CLI or a host surface)',
        {},
        askedBy,
      );
      stop();
    },
  };
}
