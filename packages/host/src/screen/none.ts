// A host on a system Screen control does not support: it says so, every time.

import { ScreenUnavailableError, type ScreenDriver } from './driver.js';

export function createUnsupportedScreenDriver(platform: string): ScreenDriver {
  const reason = `Screen control is not available on ${platform}`;
  const no = async (): Promise<never> => {
    throw new ScreenUnavailableError(reason);
  };
  return {
    probe: async () => ({ reach: 'none', reason, apps: [] }),
    open: no,
    look: no,
    act: no,
    reachesPatch: no,
    screenshot: no,
    pointer: no,
    keys: no,
    type: no,
    personLastSeenAt: async () => undefined,
    showSession: async () => undefined,
    onPerson: () => undefined,
    openPermissionSettings: no,
    requestPermission: no,
    forget: () => undefined,
    close: () => undefined,
  };
}
