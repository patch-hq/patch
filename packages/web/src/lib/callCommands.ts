// A call changes by a command through the server to its host (spec/07 § A call is
// a record), held until the server hands it on and sent again while it does not.

import { CallCommandOutbox } from '@patch/wire/call-command';
import { getActiveWs } from '../api/ws.js';

export const callCommands = new CallCommandOutbox({
  send: (event) => {
    const ws = getActiveWs();
    if (!ws) throw new Error('not connected to the server');
    ws.send(event);
  },
});
