import { encode } from '@patch/wire';
import type { CallRelay } from '../call-relay.js';
import type { FrameTable } from './table.js';

export interface CallFrameDeps {
  calls: Pick<CallRelay, 'command' | 'legacyEnd' | 'legacyAnswer'>;
}

export function callFrames(deps: CallFrameDeps): FrameTable {
  return {
    'call.command': async (event, conn) =>
      conn.socket.send(encode(await deps.calls.command(conn, event))),
    'voice.end_call_request': async (event, conn) =>
      conn.socket.send(encode(await deps.calls.legacyEnd(conn.surfaceId, event))),
    'chat.call_response': (event, conn) => deps.calls.legacyAnswer(conn, event),
  };
}
