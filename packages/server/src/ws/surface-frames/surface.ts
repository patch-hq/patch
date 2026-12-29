import { CLOSE_MALFORMED_FRAME, encode } from '@patch/wire';
import type { Logger } from 'pino';
import { serverClose } from '../../areas/connections.js';
import { isPersonsApp } from '../../caller/caller.js';
import type { ActivityLog } from '../../activity-log.js';
import type { PresenceTracker } from '../../presence.js';
import type { Registry } from '../../registry.js';
import type { SpeechEngineStore } from '../../speech-engines.js';
import { noteSeen } from '../note-seen.js';
import { rows, type FrameTable } from './table.js';

export interface SurfaceFrameDeps {
  logger: Logger;
  registry: Pick<Registry, 'touchSurface'>;
  presence: Pick<PresenceTracker, 'heartbeat' | 'input'>;
  activity?: Pick<ActivityLog, 'recordVisibility'>;
  speechEngines?: Pick<SpeechEngineStore, 'set'>;
  /** A surface on a host's own machine said the host is going to sleep, or is awake. */
  onHostSleep?: (hostId: string, asleep: boolean) => void;
}

/** The surface's own liveness and presence frames. */
export function surfaceFrames(deps: SurfaceFrameDeps): FrameTable {
  return {
    'surface.heartbeat': (_event, conn, log) => {
      deps.presence.heartbeat(conn.accountId, conn.surfaceId);
      noteSeen(deps, conn.surfaceId);
      // An application-level pong lets the surface detect a half-open socket on
      // flaky mobile data, where TCP dies silently and `close` never fires.
      try {
        conn.socket.send(encode({ type: 'surface.heartbeat_ack' }));
      } catch (err) {
        log.warn({ err }, 'failed to send surface.heartbeat_ack');
      }
    },
    'surface.input': (event, conn) => {
      // Only a person's own app says its machine is asleep or locked (spec/07 § What its
      // credential can do); of anything else the idle time is kept.
      const personsApp = isPersonsApp(conn);
      if (personsApp && event.machineHostId !== undefined) {
        deps.onHostSleep?.(event.machineHostId, event.away === 'asleep');
      }
      deps.presence.input(conn.accountId, conn.surfaceId, event.idleMs, Date.now(), {
        scope: event.scope,
        ...(personsApp && event.away ? { away: event.away } : {}),
      });
    },
    'surface.speech_engines': (event, conn) => {
      deps.speechEngines?.set(conn.surfaceId, { stt: event.stt, tts: event.tts });
    },
    ...rows(['surface.foregrounded', 'surface.backgrounded'], (event, conn) => {
      // Reuses heartbeat so an explicit foreground does not fall stale, and is the
      // visibility half of `patch_activity`'s dwell-time reconstruction.
      deps.presence.heartbeat(conn.accountId, conn.surfaceId);
      deps.activity?.recordVisibility(conn.surfaceId, event.type === 'surface.foregrounded');
    }),
    ...rows(['hello', 'auth.proof'], (event, conn, log) => {
      log.warn({}, `unexpected ${event.type} after auth`);
      serverClose(conn.socket, CLOSE_MALFORMED_FRAME, `duplicate ${event.type}`);
    }),
  };
}
