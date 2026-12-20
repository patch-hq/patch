import { MIN_SERVER_PROTOCOL, decodeCompat, errorCopy, type WireEvent } from '@patch/wire';
import { connectionPlatform } from '../platform.js';

/** The toast condition for a server below `MIN_SERVER_PROTOCOL` or one that cannot renew; ended by a current server's greeting or `close()`. */
export const SERVER_TOO_OLD = 'serverTooOld' as const;

/**
 * The protocol an `auth.ok` states when it is below `MIN_SERVER_PROTOCOL`, else null. Read from the raw
 * frame before decoding: an older server's messages are exactly what this build cannot decode.
 */
export function olderServerProtocol(data: string): number | null {
  if (!data.includes('"auth.ok"')) return null;
  let frame: { type?: unknown; protocol?: unknown };
  try {
    frame = JSON.parse(data) as typeof frame;
  } catch {
    return null;
  }
  if (frame.type !== 'auth.ok') return null;
  const protocol = typeof frame.protocol === 'number' ? frame.protocol : 0;
  return protocol < MIN_SERVER_PROTOCOL ? protocol : null;
}

export function sayServerTooOld(protocol: number): void {
  console.error(
    `[patch] server speaks protocol ${protocol}; this client needs ${MIN_SERVER_PROTOCOL}`,
  );
  connectionPlatform().report.error(errorCopy.title('serverTooOld'), {
    detail:
      'This server is older than this app supports. Update the Patch server; the app reconnects once it has.',
    condition: SERVER_TOO_OLD,
  });
}

/** A frame this client cannot read at all: said once per event type, never per frame, and counted in `wireCompatStats().unreadable`. */
function unreadable(
  unreadableSaid: Set<string>,
  error: Error,
  data: string,
  serverVersion: string | undefined,
): void {
  let type = '<invalid JSON>';
  try {
    type = String((JSON.parse(data) as { type?: unknown }).type).slice(0, 64);
  } catch {
    // stays <invalid JSON>
  }
  console.error(`[patch] wire: a ${type} frame could not be read: ${error.message}`);
  if (unreadableSaid.has(type)) return;
  unreadableSaid.add(type);
  const platform = connectionPlatform();
  const toast = platform.clientUpdate.unreadable(error, type, serverVersion);
  if (toast) platform.report.error(errorCopy.title('versionMismatch'), { detail: toast.detail });
}

/**
 * Reads the frames of one connection. `decodeCompat`, not `decode`: this client can be older than the host that
 * sent it, and an additive field must not take the app down. A genuinely malformed frame is reported; null
 * means nothing to route. What is said about a frame is said once per connection, since `chat.state` arrives
 * constantly; the durable record is `wireCompatStats()`.
 */
export function createFrameReader(): {
  read(data: string, serverVersion: string | undefined): WireEvent | null;
} {
  const compatSeen = new Set<string>();
  const unreadableSaid = new Set<string>();

  /** Say once per distinct thing that something from a newer sender was ignored (spec/03 § Forward compatibility). */
  const noteFirstSight = (what: string): void => {
    if (compatSeen.has(what)) return;
    compatSeen.add(what);
    console.warn(`[patch] wire: ignoring unknown ${what} — this surface is behind the host`);
  };

  return {
    read(data, serverVersion) {
      let result: ReturnType<typeof decodeCompat>;
      try {
        result = decodeCompat(data);
      } catch (error) {
        unreadable(unreadableSaid, error as Error, data, serverVersion);
        return null;
      }
      if (!result.ok) {
        noteFirstSight(`type ${result.type}`);
        return null;
      }
      for (const path of result.tolerated) noteFirstSight(`field ${path}`);
      for (const value of result.unknownValues) noteFirstSight(`value ${value}`);
      return result.event;
    },
  };
}
