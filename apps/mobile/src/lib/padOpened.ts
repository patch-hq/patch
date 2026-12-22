// Which Pads this device has loaded the editor for. A Pad never opened here has nothing on the device to open offline.

import { store } from './credential';

const PREFIX = 'patch.pad.opened:';

export const hasOpenedPad = (padId: string): boolean => store().getBoolean(PREFIX + padId) === true;

export const markPadOpened = (padId: string): void => store().set(PREFIX + padId, true);

export function forgetOpenedPads(): void {
  for (const key of store().getAllKeys()) if (key.startsWith(PREFIX)) store().remove(key);
}
