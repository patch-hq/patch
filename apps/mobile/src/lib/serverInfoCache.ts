// The last answer of `GET /api/server`, so Settings → Server shows something
// while the server is unreachable. The page's fetch replaces it on every open.

import type { ServerInfo } from '@patch/wire';
import { store, SERVER_INFO_KEY } from './credential';

/** The cached answer, or undefined when nothing usable is on disk; unreadable content is reported and dropped. */
export function loadCachedServerInfo(): ServerInfo | undefined {
  const raw = store().getString(SERVER_INFO_KEY);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as ServerInfo;
  } catch (e) {
    store().remove(SERVER_INFO_KEY);
    console.error('server info cache:', (e as Error).message);
    return undefined;
  }
}

export function saveCachedServerInfo(info: ServerInfo): void {
  store().set(SERVER_INFO_KEY, JSON.stringify(info));
}
