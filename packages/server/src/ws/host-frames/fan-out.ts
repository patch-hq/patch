import { encode, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface, SurfaceConnections } from '../../areas/connections.js';
import type { ChatHistory } from '../history.js';

/** A surface with this much unsent is not keeping up: it is dropped, and resyncs from its position. */
export const SLOW_SURFACE_BYTES = 8 * 1024 * 1024;

/**
 * Chat events a surface sees only for a chat it is watching (`chat.focus_change`,
 * a history request, a message sent). State-level events (spawned, state,
 * stopped) drive the sidebar and reach every surface, except those of a subagent, which no
 * sidebar lists.
 */
const DETAIL_LEVEL_EVENT_TYPES: ReadonlySet<WireEvent['type']> = new Set([
  'chat.message',
  'chat.note',
  'chat.message_delta',
  'chat.tool_call',
  'chat.tool_result',
  'chat.permission_request',
  'chat.permission_expiry_update',
  'chat.queued',
  'chat.dequeued',
  'chat.artifact',
  'chat.tool_run_summary',
  'chat.voice_handoff',
  'patch.host_file_changed',
  'patch.host_file_activity',
  'patch.browser_view.frame',
  'patch.browser_view.status',
  'patch.browser_handoff.state',
  'patch.browser_view.clipboard',
  'patch.browser_view.form',
  'meeting.state',
  'chat.running',
]);

export interface FanOutDeps {
  logger: Logger;
  history: Pick<ChatHistory, 'divert'>;
  connections: Pick<
    SurfaceConnections,
    'allConns' | 'sendToAll' | 'sendToSurface' | 'connectedSurfaceIds' | 'tap'
  >;
}

function sendOrDrop(conn: ConnectedSurface, wire: string): boolean {
  if (conn.socket.bufferedAmount > SLOW_SURFACE_BYTES) {
    conn.socket.close(1013, 'too slow');
    return false;
  }
  conn.socket.send(wire);
  return true;
}

/** Deliver one host frame to the surfaces it is for; `subagent` says it is about a subagent's chat. */
export function fanOut(deps: FanOutDeps, event: WireEvent, subagent = false): void {
  const { connections, logger } = deps;
  if (!('forSurfaceId' in event) && !subagent) {
    connections.tap(event);
  }
  if (
    'forSurfaceId' in event &&
    typeof (event as { forSurfaceId?: unknown }).forSurfaceId === 'string'
  ) {
    const targetId = (event as { forSurfaceId: string }).forSurfaceId;
    const { forSurfaceId: _strip, ...rest } = event as WireEvent & { forSurfaceId?: string };
    void _strip;
    if (!connections.sendToSurface(targetId, rest as WireEvent)) {
      // A surface that disconnects mid-request is routine and resyncs on reconnect, except
      // for `chat.input_ack`: losing that leaves a surface stuck on "Sending…".
      const level = event.type === 'chat.input_ack' ? 'error' : 'warn';
      logger[level](
        { type: event.type, targetId, connectedSurfaceIds: connections.connectedSurfaceIds() },
        'addressed event undeliverable: no live socket for surface; dropping',
      );
    }
    return;
  }

  if ('chatId' in event && typeof event.chatId === 'string') {
    const chatId: string = event.chatId;
    const isDetail = subagent || DETAIL_LEVEL_EVENT_TYPES.has(event.type);
    const wire = encode(event);
    let fanout = 0;
    for (const conn of connections.allConns()) {
      if (isDetail && !conn.watchedChats.has(chatId)) continue;
      if (deps.history.divert(conn, chatId, event)) continue;
      if (!sendOrDrop(conn, wire)) continue;
      fanout++;
    }
    logger.debug({ type: event.type, chatId, fanout, isDetail }, 'fanout chat-scoped event');
    return;
  }

  connections.sendToAll(event);
}
