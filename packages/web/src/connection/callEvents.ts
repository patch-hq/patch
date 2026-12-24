// Owns the calls: the hosts' call records, this surface's own line, and what is said aloud to it.

import { callCommands } from '@patch/client';
import type { Connection } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { answerDeviceLogRequest } from '../lib/deviceLog.js';
import { playCallSound } from '../lib/callSound.js';
import { callSurface } from '../lib/callSurface.js';
import { speakInterrupt } from '../lib/speakInterrupt.js';
import { useUiStore } from '../stores/uiStore.js';
import { ringIncoming } from './ring.js';

export function registerCallEvents(conn: Connection): void {
  // The hosts' calls arrive whole on connect and one at a time as they change; this surface's own call is the one it holds the line of.
  const onCall = (event: Parameters<typeof callSurface.apply>[0]): void => {
    const { lostCall, rang } = callSurface.apply(event);
    if (lostCall) playCallSound('ended');
    if (rang) ringIncoming();
  };
  conn.own('call.set', onCall);
  conn.own('call.record', onCall);
  conn.own('call.ack', (event) => callCommands.acked(event.requestId));
  // The call stays on the chat it was on; the switch this surface asked for could not be made.
  conn.own('call.refused', (event) =>
    useUiStore.getState().pushError(errorCopy.title('callNotSwitched'), { detail: event.message }),
  );
  // Under `auto-notify` a call is spoken aloud rather than ringing.
  conn.own('chat.speak', (event) => void speakInterrupt(event.callId, event.chatId, event.message));
  conn.own(
    'device.log_request',
    (event) =>
      void answerDeviceLogRequest(event.requestId, event.sinceMs).catch((e: Error) =>
        console.error('device log:', e.message),
      ),
  );
}
