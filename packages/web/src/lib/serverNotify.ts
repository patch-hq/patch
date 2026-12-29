import { errorCopy, shouldShowNotification, stripMarkdown, type NotifyEvent } from '@patch/wire';
import { focusedChatId } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { showBrowserNotification } from './browserNotifications.js';
import { getDesktopBridge } from './desktopBridge.js';
import { browserNotificationsOff } from './notificationsMaster.js';
import { hasRecentInput } from './inputPresence.js';

/**
 * Whether the user is in `chatId` on this computer: the window is visible and
 * focused, the chat is the one in the tab they are working in, and they have just
 * touched the computer.
 */
async function userInChat(chatId: string): Promise<boolean> {
  return (
    document.visibilityState === 'visible' &&
    document.hasFocus() &&
    focusedChatId(useLayoutStore.getState()) === chatId &&
    (await hasRecentInput())
  );
}

/**
 * Raise a desktop-channel notify as an OS toast (the shell, over its bridge) or
 * a web Notification (a plain browser tab). Dropped only when the user is in
 * the notification's chat on this computer.
 */
export async function showServerNotify(event: NotifyEvent): Promise<void> {
  try {
    if (!shouldShowNotification(event.priority, await userInChat(event.chatId))) return;
    raise(event);
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.title('pushFailed'), {
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

function raise(event: NotifyEvent): void {
  const body = stripMarkdown(event.message);
  const bridge = getDesktopBridge();
  if (bridge) {
    bridge.notify?.({
      title: 'Patch',
      body,
      chatId: event.chatId,
      ...(event.cardId ? { cardId: event.cardId } : {}),
      ...(event.hostId ? { hostId: event.hostId } : {}),
      ...(event.priority ? { priority: event.priority } : {}),
      ...(event.kind ? { kind: event.kind } : {}),
      ...(event.actions ? { actions: event.actions } : {}),
    });
    return;
  }
  if (browserNotificationsOff()) return;
  showBrowserNotification({
    body,
    chatId: event.chatId,
    ...(event.cardId ? { cardId: event.cardId } : {}),
    ...(event.hostId ? { hostId: event.hostId } : {}),
    ...(event.kind ? { kind: event.kind } : {}),
    ...(event.priority ? { priority: event.priority } : {}),
  });
}
