// Keeps this device's own master switch (desktop main / browser storage — what
// the tray menu and local toasts obey) in step with its synced level in
// `deviceNotifications`, both ways: a level set from another device lands here,
// and a tray flip is written back so every device sees it.

import { usePreference, usePreferencesStore } from '@patch/client';
import { useEffect } from 'react';
import { useUiStore } from '../stores/uiStore.js';
import { patchShared } from '../routes/settings/sharedWrite.js';
import { getDesktopBridge } from './desktopBridge.js';
import { levelOf, writeNotificationsOff } from './notificationsMaster.js';

export function useNotificationLevelSync(): void {
  const details = usePreferencesStore((s) => s.details);
  const levels = usePreference((p) => p.deviceNotifications);
  const pushError = useUiStore((s) => s.pushError);
  const ownId = details?.devices.find((d) => d.isCurrent)?.surfaceId ?? null;
  const level = ownId === null ? null : levelOf(levels, ownId);

  useEffect(() => {
    if (level === null) return;
    writeNotificationsOff(level === 'off').catch((err: unknown) =>
      console.error('notification level sync:', err instanceof Error ? err.message : String(err)),
    );
  }, [level, pushError]);

  useEffect(() => {
    if (ownId === null || level === null) return;
    return getDesktopBridge()?.onNotificationsOffChange?.((off) => {
      if (off && level !== 'off') {
        void patchShared('notifications', { deviceNotifications: { ...levels, [ownId]: 'off' } });
      } else if (!off && level === 'off') {
        void patchShared('notifications', { deviceNotifications: { ...levels, [ownId]: 'all' } });
      }
    });
  }, [ownId, level, levels]);
}
