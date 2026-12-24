// A chat's screen session as a surface shows it, and the one way a surface changes who has the computer
// (spec/02 § Screen control). The host owns the session; nothing here works any of it out.

import type { PatchScreenControlDriveEvent, ScreenSessionView, WireEvent } from '@patch/wire';
import { useChatStore } from '../chat/store.js';
import { usePresenceStore } from '../stores/presenceStore.js';

export type ScreenDriveAction = PatchScreenControlDriveEvent['action'];

export function sendScreenDrive(
  send: (event: WireEvent) => void,
  chatId: string,
  action: ScreenDriveAction,
): void {
  send({ type: 'patch.screen_control.drive', chatId, action });
}

/** The chat's session: `null` when it has none or its host is offline, `undefined` until the host has said. */
export function useScreenSession(chatId: string): ScreenSessionView | null | undefined {
  const row = useChatStore((s) => s.chats[chatId]);
  const online = usePresenceStore((s) => (row ? s.hosts[row.hostId]?.online === true : false));
  return online ? row?.screen : null;
}
