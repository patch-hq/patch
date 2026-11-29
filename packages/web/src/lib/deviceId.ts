// This browser's fixed identity for the server's device list (spec/10 §
// Surface linking). Made once and kept, so signing in again in the same browser
// updates its entry instead of adding another.

const KEY = 'patch.deviceId';

export function browserDeviceId(
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): string {
  const kept = storage.getItem(KEY);
  if (kept !== null && kept !== '') return kept;
  const made = crypto.randomUUID();
  storage.setItem(KEY, made);
  return made;
}
