// What a surface asks of a call (spec/07 § A call is a record). The command is sent through the server to the
// call's host; the client holds it until the server hands it on.

import type { CallCommandEvent } from './call-model.js';

/** What a surface asks for; the server adds who is asking. */
export type CallRequest = Omit<
  CallCommandEvent,
  'type' | 'requestId' | 'surfaceId' | 'surfaceKind'
>;
