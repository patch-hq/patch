// This phone's own level in the synced `deviceNotifications` map decides its
// local master switch: Off drops the push token, anything else registers it.
// Runs on every settings change, so a level set from another device lands here.

import { usePreferencesStore } from '@patch/client';
import { notificationsOff } from './notificationsMaster';
import { setNotificationsOff } from './push';

let unsubscribe: (() => void) | null = null;
let applying = false;

export function startNotificationLevelSync(): void {
  if (unsubscribe) return;
  unsubscribe = usePreferencesStore.subscribe((state) => {
    const own = state.details?.devices.find((d) => d.isCurrent);
    if (!state.preferences || !own || applying) return;
    const wantOff = state.preferences.deviceNotifications[own.surfaceId] === 'off';
    if (wantOff === notificationsOff()) return;
    applying = true;
    setNotificationsOff(wantOff)
      .catch((e: Error) => console.error('notification level sync:', e.message))
      .finally(() => {
        applying = false;
      });
  });
}
