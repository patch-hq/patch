// A call changes by a command through the server to its host (spec/07 § A call is a record), held until the
// server hands it on (`call.ack`) and sent again while it does not. Every command is safe to deliver twice:
// the host finds the call already as asked.

import type { CallCommandEvent } from '@patch/wire';
import type { CallRequest } from '@patch/wire/call-command';
import { deliveryPlatform } from '../platform.js';
import { Retransmitter } from './retransmit.js';

const held = new Retransmitter<CallCommandEvent>({
  send: (event) => deliveryPlatform().send(event),
});
let seq = 0;

export const callCommands = {
  /** Ask: send now and hold until the server answers. */
  request(request: CallRequest): void {
    const requestId = `${request.op}-${Date.now().toString(36)}-${seq++}`;
    held.hold(requestId, { type: 'call.command', requestId, ...request });
  },
  acked: (requestId: string): void => void held.ack(requestId),
  redeliver: (): void => held.redeliver(),
  reset: (): void => held.reset(),
  size: (): number => held.size(),
};
