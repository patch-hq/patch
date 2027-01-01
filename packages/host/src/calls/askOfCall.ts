// Where what an agent asks of a chat's call is decided and done (spec/07 § Switching a call's chat).

import type { Daemon } from '../chatRunner.js';
import type { RemoteHost } from '../link/remoteHost.js';
import type { Asking } from '../permission/asking.js';
import { mayOnRelated } from '../permission/reach.js';
import { runCallAction, type CallAction, type CallActionDeps } from './callAction.js';

export interface AskOfCallDeps extends CallActionDeps {
  daemon: Pick<Daemon, 'chatState'>;
  callActionViaServer: RemoteHost['callActionViaServer'];
}

/**
 * What the caller does unasked in its lineage is done here, and by the server's finding when this host runs no
 * such call. Any other chat, and any at all from a restricted caller, goes to the server at once, which asks the
 * person, finds the call and passes it back if it is here.
 */
export function createAskOfCall(d: AskOfCallDeps) {
  return async (
    sourceChatId: string,
    targetChatId: string,
    action: CallAction,
    asking: Asking,
  ): Promise<string> => {
    const viaServer = { sourceChatId, targetChatId, action };
    if (asking.restricted || !mayOnRelated(sourceChatId, targetChatId, 'call.change', d.daemon)) {
      return await d.callActionViaServer(viaServer, asking);
    }
    const here = await runCallAction({ targetChatId, action }, d);
    // A chat's call is run by the chat's host, so for a chat here that is the whole answer. A line to
    // say goes to the call the user is on, whichever chat that is.
    const answered =
      here !== 'no_call' || (action.kind !== 'say' && d.daemon.chatState.has(targetChatId));
    return answered
      ? here
      : await d.callActionViaServer({ ...viaServer, mayRingInstead: true }, asking);
  };
}
