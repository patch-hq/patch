// The phone's Take over, Hand back and Stop for a chat's screen session (spec/02 § Screen control).

import { errorCopy, type WireEvent } from '@patch/wire';
import { sendScreenDrive, type ScreenDriveAction } from '@patch/client';
import { getWs } from '../api/ws';
import { useUiStore } from '../stores/uiStore';

/** With no link the press says so: a Stop that silently went nowhere would leave the agent driving. */
export function sendScreen(event: WireEvent): void {
  try {
    getWs().send(event);
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.title('notConnected'), { detail: err as Error });
  }
}

export function driveScreen(chatId: string, action: ScreenDriveAction): void {
  sendScreenDrive(sendScreen, chatId, action);
}
