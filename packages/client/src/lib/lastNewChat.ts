// What the user last chose in a NEW chat (host, folder, model, permission
// mode) — the one source the new-chat screen opens on (spec/15 § New chat flow).
// Written only when a new chat is created from that screen: never by hidden or
// job chats, never by continuing an existing chat, and never read live — the
// screen reads it once on open, so nothing that changes while it is showing
// can move the options under the user's thumb.

import { canonicalizeHostNames, type PermissionMode } from '@patch/wire';
import { platform } from '../platform.js';

const KEY = 'patch.newChat.last.v1';

export interface LastNewChat {
  hostId: string;
  folder: string;
  model: string | null;
  permissionMode?: PermissionMode | null;
}

export function loadLastNewChat(): LastNewChat | null {
  const raw = platform().storage.getString(KEY);
  if (raw === undefined) return null;
  let parsed: Partial<LastNewChat>;
  try {
    parsed = canonicalizeHostNames(JSON.parse(raw)) as Partial<LastNewChat>;
  } catch (e) {
    throw new Error(`lastNewChat: stored value is not JSON (${(e as Error).message})`);
  }
  if (typeof parsed.hostId !== 'string' || typeof parsed.folder !== 'string') {
    throw new Error('lastNewChat: stored value has no hostId/folder');
  }
  return {
    hostId: parsed.hostId,
    folder: parsed.folder,
    model: typeof parsed.model === 'string' ? parsed.model : null,
    permissionMode: (parsed.permissionMode as PermissionMode | null | undefined) ?? null,
  };
}

export function saveLastNewChat(v: LastNewChat): void {
  platform().storage.set(KEY, JSON.stringify(v));
}
