import { encode } from '@patch/wire';
import type { CallRelay } from '../call-relay.js';
import type { FrameTable } from './table.js';

export interface CallFrameDeps {
  calls: Pick<CallRelay, 'command'>;
}

export function callFrames(deps: CallFrameDeps): FrameTable {
  return {
    'call.command': async (event, conn) => {
      const ack = await deps.calls.command(conn, event);
      if (ack === 'later' || 'refused' in ack) return ack;
      conn.socket.send(encode(ack));
    },
  };
}
