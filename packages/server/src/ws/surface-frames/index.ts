import {
  encode,
  isHostAddressedSurfaceEvent,
  OUT_OF_BAND_SEQ,
  CLOSE_MALFORMED_FRAME,
  type WireEvent,
} from '@patch/wire';
import type { Logger } from 'pino';
import { serverClose, type ConnectedSurface } from '../../areas/connections.js';
import type { Registry } from '../../registry.js';
import { callFrames, type CallFrameDeps } from './calls.js';
import { chatFrames, queueFrames, type ChatFrameDeps } from './chat.js';
import { feedFrames, type FeedFrameDeps } from './feed.js';
import { hostFrames, type HostFrameDeps } from './hosts.js';
import { storeFrames, type StoreFrameDeps } from './stores.js';
import { surfaceFrames, type SurfaceFrameDeps } from './surface.js';
import type { FrameTable, Handler } from './table.js';

export type SurfaceFramesDeps = SurfaceFrameDeps &
  ChatFrameDeps &
  FeedFrameDeps &
  StoreFrameDeps &
  HostFrameDeps &
  CallFrameDeps & { registry: Pick<Registry, 'isRegisteredHost' | 'registeredHostIds'> };

/** What a surface sends, by frame type. A type with no entry is refused and its socket closed. */
export function surfaceFrameTable(deps: SurfaceFramesDeps): FrameTable {
  return {
    ...surfaceFrames(deps),
    ...chatFrames(deps),
    ...queueFrames(deps),
    ...feedFrames(deps),
    ...storeFrames(deps),
    ...hostFrames(deps),
    ...callFrames(deps),
  };
}

export class SurfaceFrames {
  private readonly handlers: Map<string, Handler>;

  constructor(private readonly deps: SurfaceFramesDeps) {
    this.handlers = new Map(Object.entries(surfaceFrameTable(deps)) as [string, Handler][]);
  }

  /**
   * One frame the server fails to handle is that frame's failure, logged with
   * its type. Thrown from the socket's message handler it exited the server, and
   * the surface resending the same frame on reconnect did it again.
   */
  readonly handle = (conn: ConnectedSurface, event: WireEvent, log: Logger): void => {
    try {
      this.dispatch(conn, event, log);
    } catch (err) {
      log.error(
        { err, type: event.type, surfaceId: conn.surfaceId },
        'ws: handling a surface frame failed',
      );
    }
  };

  private dispatch(conn: ConnectedSurface, event: WireEvent, log: Logger): void {
    const slog = log.child({
      accountId: conn.accountId,
      surfaceId: conn.surfaceId,
      ...('chatId' in event && typeof event.chatId === 'string' ? { chatId: event.chatId } : {}),
    });

    // A frame that names a host this account has not registered is refused before
    // anything is allocated or relayed: relaying it would hand the work to whichever
    // host is attached, which is the wrong filesystem the moment there are two.
    // Gated by type, so a type that is not valid surface→server at all is still
    // closed as a bad frame rather than answered with a host error.
    const addressed = isHostAddressedSurfaceEvent(event.type)
      ? (event as { hostId?: unknown }).hostId
      : undefined;
    if (typeof addressed === 'string' && !this.deps.registry.isRegisteredHost(addressed)) {
      slog.warn(
        { type: event.type, hostId: addressed, known: this.deps.registry.registeredHostIds() },
        'host-addressed frame rejected: unregistered hostId',
      );
      const chatId =
        'chatId' in event && typeof event.chatId === 'string' ? event.chatId : 'pending-spawn';
      conn.socket.send(
        encode({
          type: 'chat.error',
          chatId,
          error: {
            code: 'host_not_registered',
            message: `no host registered with hostId: ${addressed}`,
          },
          seq: OUT_OF_BAND_SEQ,
        }),
      );
      return;
    }

    const handler = this.handlers.get(event.type);
    if (!handler) {
      slog.warn({ type: event.type }, 'rejecting surface→server frame of disallowed type');
      serverClose(conn.socket, CLOSE_MALFORMED_FRAME, 'frame type not valid surface→server');
      return;
    }
    handler(event as never, conn, slog);
  }
}
