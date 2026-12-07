import { errorCopy, shouldShowNotification, type NotifyEvent } from '@patch/wire';
import { useLayoutStore, visibleChatIds } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { showBrowserNotification } from './browserNotifications.js';
import { getDesktopBridge } from './desktopBridge.js';
import { browserNotificationsOff } from './notificationsMaster.js';
import { stripMarkdown } from './stripMarkdown.js';

/**
 * Raise a desktop-channel notify as an OS toast (the shell, over its bridge) or
 * a web Notification (a plain browser tab). Dropped only when this window has
 * focus and is showing the notification's chat.
 */
export function showServerNotify(event: NotifyEvent): void {
  const chatOnScreen =
    document.hasFocus() && visibleChatIds(useLayoutStore.getState().groups).has(event.chatId);
  if (!shouldShowNotification(event.priority, chatOnScreen)) return;

  const body = stripMarkdown(event.message);
  const bridge = getDesktopBridge();
  if (bridge) {
    bridge.notify?.({
      title: 'Patch',
      body,
      chatId: event.chatId,
      ...(event.hostId ? { hostId: event.hostId } : {}),
      ...(event.priority ? { priority: event.priority } : {}),
      ...(event.kind ? { kind: event.kind } : {}),
      ...(event.actions ? { actions: event.actions } : {}),
    });
    return;
  }
  if (browserNotificationsOff()) return;
  try {
    showBrowserNotification({
      body,
      chatId: event.chatId,
      ...(event.hostId ? { hostId: event.hostId } : {}),
      ...(event.kind ? { kind: event.kind } : {}),
      ...(event.priority ? { priority: event.priority } : {}),
    });
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.title('pushFailed'), {
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}
