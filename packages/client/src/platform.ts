// What a surface supplies to the shared client code. Each surface configures it once, before
// anything that reads storage at import (toolsStore), by importing its own clientPlatform first.

export interface KeyValueStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface PlatformAdapter {
  storage: KeyValueStorage;
  /** A server path (`/api/...`) as the address this surface reaches it at; read per call. */
  serverUrl(path: string): string;
}

let adapter: PlatformAdapter | undefined;

export function configureClient(next: PlatformAdapter): void {
  adapter = next;
}

export function platform(): PlatformAdapter {
  if (!adapter) throw new Error('@patch/client used before configureClient()');
  return adapter;
}
