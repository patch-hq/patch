// expo-secure-store stand-in for unit tests: Android Keystore / iOS Keychain as
// a map on globalThis, which outlives vi.resetModules() as the real one outlives a restart.
const items: Map<string, string> = ((
  globalThis as unknown as { __secureStoreItems?: Map<string, string> }
).__secureStoreItems ??= new Map());

export interface SecureStoreOptions {
  keychainAccessible?: number;
}
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 1;

export function getItem(key: string, _options?: SecureStoreOptions): string | null {
  return items.get(key) ?? null;
}
export function setItem(key: string, value: string, _options?: SecureStoreOptions): void {
  items.set(key, value);
}

/** Test helper: the phone's secure storage loses everything. */
export function __clearSecureStore(): void {
  items.clear();
}
