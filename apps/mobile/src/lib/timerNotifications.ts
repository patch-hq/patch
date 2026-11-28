// A timer's ring reaches a put-away phone as a notification (spec/16 § Timers and
// alarms). Once the timer is no longer ringing (stopped here, on another surface,
// or by the voice) its notification is taken down, so a silenced alarm does not
// sit in the tray.

import * as Notifications from 'expo-notifications';
import type { Timer } from '@patch/wire';

export async function dismissStoppedTimerNotifications(timers: readonly Timer[]): Promise<void> {
  const ringing = new Set(timers.filter((t) => t.state === 'ringing').map((t) => t.id));
  const shown = await Notifications.getPresentedNotificationsAsync();
  for (const n of shown) {
    const data = n.request.content.data;
    if (data?.['kind'] !== 'timer') continue;
    if (!ringing.has(String(data['timerId']))) {
      await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  }
}
