// What a tap on a home-screen widget does without opening the app (spec/15 §
// Home-screen widgets; HomeActionService.kt): Approve, Deny, or the reply
// sheet's text, sent over its own short-lived connection as a notification's
// actions are.

import { AppRegistry } from 'react-native';
import type { NotificationDeliveryResult } from './notificationDelivery';

export const HOME_ACTION_TASK = 'PatchHomeAction';

export type HomeAction = { actionId: string; chatId: string } & (
  | { by: 'reply'; text: string }
  | { by: 'question'; text: string; requestId: string; questionText: string; notice: string }
  | { by: 'approval'; decision: 'approve' | 'deny'; requestId: string; notice: string }
);

async function send(action: HomeAction): Promise<NotificationDeliveryResult> {
  const delivery = await import('./notificationDelivery');
  const { chatId } = action;
  switch (action.by) {
    case 'reply':
      return delivery.sendBackgroundChatInput(chatId, action.text, { localId: action.actionId });
    case 'question':
      return delivery.sendBackgroundQuestionAnswer(
        chatId,
        action.requestId,
        action.questionText,
        action.text,
        action.notice,
      );
    case 'approval':
      return delivery.sendBackgroundPermissionDecision(
        chatId,
        action.requestId,
        action.decision,
        action.notice,
      );
  }
}

export async function performHomeAction(action: HomeAction): Promise<void> {
  // Loaded when a tap needs them: this module is defined at the app's entry, ahead of the app.
  const { homeWidgetsModule } = await import('./ready/homeWidgets');
  const { refreshReadySurfaces } = await import('./ready/readySurfaces');
  const { dismissChatNotifications } = await import('./chatNotifications');
  let result: NotificationDeliveryResult = 'failed';
  try {
    result = await send(action);
  } catch (e) {
    console.error(`home action not delivered: ${(e as Error).message}`);
  }
  await homeWidgetsModule().actionSettled(action.actionId, result);
  if (result === 'failed') return;
  if (result === 'sent') await dismissChatNotifications(action.chatId);
  await refreshReadySurfaces();
}

export function defineHomeActionTask(): void {
  AppRegistry.registerHeadlessTask(HOME_ACTION_TASK, () => performHomeAction);
}
