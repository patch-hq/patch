// The background task that sends a ring's decline when the app was not running
// (spec/15 § Incoming call; CallDeclineTaskService.kt). It is defined at the app's
// entry, before anything else loads, as a headless task must be.

import { AppRegistry } from 'react-native';
import { api } from '../api/rest';

export const CALL_DECLINE_TASK = 'PatchCallDecline';

/** Send the decline: the host ends the ring on every device and tells the calling agent. */
export async function sendDecline(callId: string | undefined): Promise<void> {
  if (callId === undefined) throw new Error('a background decline needs its callId');
  await api.callCommand({ requestId: `end-bg-${Date.now().toString(36)}`, op: 'end', callId });
}

export function defineCallDeclineTask(): void {
  AppRegistry.registerHeadlessTask(
    CALL_DECLINE_TASK,
    () => (data: { callId?: string }) => sendDecline(data.callId),
  );
}
