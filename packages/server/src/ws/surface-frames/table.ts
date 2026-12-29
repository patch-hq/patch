import { encode, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface } from '../../areas/connections.js';

type FrameType = WireEvent['type'];

/**
 * What a handler may say of a frame, which matters only when the frame came as a `change`: `stale` is that what it
 * meant is no longer the case, `later` that its host could not be reached, `refused` why it
 * cannot be done. Nothing: taken.
 */
export type Verdict = 'stale' | 'later' | { refused: string };

export type Handler<T extends FrameType = FrameType> = (
  event: Extract<WireEvent, { type: T }>,
  conn: ConnectedSurface,
  log: Logger,
) => Verdict | void | Promise<Verdict | void>;

/** Frame type to handler. */
export type FrameTable = { [T in FrameType]?: Handler<T> };

/** One handler for several frame types. */
export function rows<T extends FrameType>(types: readonly T[], handler: Handler<T>): FrameTable {
  return Object.fromEntries(types.map((type) => [type, handler]));
}

/**
 * Refuse a surface frame with a named reason. Control errors carry
 * no seq: they are not part of any chat's replayable stream.
 */
export function sendControlError(
  conn: ConnectedSurface,
  code: 'invalid_frame' | 'bad_client_frame' | 'host_not_registered' | 'forbidden',
  message: string,
  chatId = 'pending-spawn',
): void {
  conn.socket.send(
    encode({
      type: 'chat.error',
      chatId,
      error: { code, message },
    }),
  );
}
