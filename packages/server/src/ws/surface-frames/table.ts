import { encode, OUT_OF_BAND_SEQ, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface } from '../../areas/connections.js';

type FrameType = WireEvent['type'];

export type Handler<T extends FrameType = FrameType> = (
  event: Extract<WireEvent, { type: T }>,
  conn: ConnectedSurface,
  log: Logger,
) => void;

/** Frame type to handler. A type with no entry is not valid surface→server. */
export type FrameTable = { [T in FrameType]?: Handler<T> };

/** One handler for several frame types. */
export function rows<T extends FrameType>(types: readonly T[], handler: Handler<T>): FrameTable {
  return Object.fromEntries(types.map((type) => [type, handler]));
}

/**
 * Refuse a surface frame with a named reason. Control errors carry
 * `OUT_OF_BAND_SEQ`: they are not part of any chat's replayable stream.
 */
export function sendControlError(
  conn: ConnectedSurface,
  code: 'invalid_frame' | 'bad_client_frame' | 'host_not_registered',
  message: string,
  chatId = 'pending-spawn',
): void {
  conn.socket.send(
    encode({
      type: 'chat.error',
      chatId,
      error: { code, message },
      seq: OUT_OF_BAND_SEQ,
    }),
  );
}
