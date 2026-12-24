// Owns the calls: the hosts' call records, this phone's own line, what is said aloud to it, and what a chat asks of the phone.

import { callCommands } from '@patch/client';
import type { Connection } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { playCallSound } from '../lib/callSounds';
import { callSurface } from '../lib/callSurface';
import { answerDeviceLogRequest } from '../lib/devLog';
import { handlePhoneControl } from '../lib/phoneControl';
import { speakInterrupt } from '../lib/speakInterrupt';
import { useUiStore } from '../stores/uiStore';

export function registerCallEvents(conn: Connection): void {
  // Every call as its host last said, and each change as it happens. This phone's own call is the one it holds the line of.
  const onCall = (event: Parameters<typeof callSurface.apply>[0]): void => {
    if (callSurface.apply(event).lostCall) void playCallSound('ended');
  };
  conn.own('call.set', onCall);
  conn.own('call.record', onCall);
  conn.own('call.ack', (event) => callCommands.acked(event.requestId));
  // The call stays on the chat it was on; the switch this surface asked for could not be made.
  conn.own('call.refused', (event) =>
    useUiStore.getState().pushError(errorCopy.title('callNotSwitched'), { detail: event.message }),
  );
  // Under `auto-notify` a call is spoken aloud rather than ringing.
  conn.own('chat.speak', (event) => speakInterrupt(event.callId, event.chatId, event.message));
  conn.own(
    'device.log_request',
    (event) =>
      void answerDeviceLogRequest(event.requestId, event.sinceMs).catch((e: Error) =>
        console.error('device log:', e.message),
      ),
  );
  // Experimental: a chat asked this phone to do something (patch_phone).
  conn.own('phone.control', (event) => handlePhoneControl(event.command));
}
