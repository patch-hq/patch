// The size of message a WebSocket may send, per socket. `ws` takes one
// `maxPayload` for the whole server and has no public way to change it for one
// socket, so this file alone reaches into a socket's receiver: the server-wide
// value is the pre-sign-in size, and a socket is given more once it is known
// who is on it. test/edge-frames.test.ts fails if the installed `ws` stops
// honouring either half.

import { FRAME_BYTES, type FrameKind } from './limits.js';

/** RFC 6455 "message too big". */
export const CLOSE_FRAME_TOO_BIG = 1009;

const DEFLATE = 'permessage-deflate';

interface Limited {
  _maxPayload: number;
}
interface Receiver extends Limited {
  prependListener(event: 'error', listener: (err: Error & { code?: string }) => void): void;
}
interface FramedSocket {
  _receiver: Receiver | null;
  _extensions: Record<string, Limited | undefined>;
  close(code: number, reason: string): void;
}

/** Both places `ws` checks a message's size: as framed, and as inflated. */
function limited(socket: FramedSocket): Limited[] {
  const receiver = socket._receiver;
  if (!receiver || typeof receiver._maxPayload !== 'number') {
    throw new Error('this version of ws has no per-socket frame limit to set');
  }
  const deflate = socket._extensions[DEFLATE];
  if (deflate && typeof deflate._maxPayload !== 'number') {
    throw new Error('this version of ws has no per-socket inflate limit to set');
  }
  return deflate ? [receiver, deflate] : [receiver];
}

const WHO: Record<FrameKind, string> = {
  preSignIn: 'before sign-in',
  surface: 'from a surface',
  device: 'from a device',
  audio: 'on an audio session',
  host: 'from a host',
};

/** Every socket the server accepted, with the limit it is held to now. */
const accepted = new WeakMap<object, { parts: Limited[]; kind: FrameKind }>();

/**
 * Called once for every socket the server accepts: a message over the socket's
 * limit closes it saying which limit that was. `ws` would close it with the
 * code alone.
 */
export function refuseOversizedFrames(socket: object): void {
  const framed = socket as FramedSocket;
  const held = { parts: limited(framed), kind: 'preSignIn' as FrameKind };
  accepted.set(socket, held);
  (held.parts[0] as Receiver).prependListener('error', (err) => {
    if (err.code !== 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') return;
    framed.close(
      CLOSE_FRAME_TOO_BIG,
      `message over the ${FRAME_BYTES[held.kind]} bytes allowed ${WHO[held.kind]}`,
    );
  });
}

/**
 * The socket's caller is now known to be a `kind`: take messages up to that
 * kind's size. A socket the server did not accept from the network is held to
 * no limit, so there is nothing to raise.
 */
export function allowFrames(socket: object, kind: Exclude<FrameKind, 'preSignIn'>): void {
  const held = accepted.get(socket);
  if (!held) return;
  for (const part of held.parts) part._maxPayload = FRAME_BYTES[kind];
  held.kind = kind;
}
