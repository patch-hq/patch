// A call changes by a command through the server to its host (spec/07 § A call is
// a record), held until the server hands it on and sent again while it does not.

import { CallCommandOutbox } from '@patch/wire/call-command';
import { getWs } from '../api/ws';

export const callCommands = new CallCommandOutbox({ send: (event) => getWs().send(event) });
