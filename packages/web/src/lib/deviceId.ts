// This browser's fixed identity for the server's device list (spec/10 §
// Surface linking). Made once and kept, so signing in again in the same browser
// updates its entry instead of adding another.

const KEY = 'patch.deviceId';

// crypto.randomUUID only exists in secure contexts (https or localhost), so it
// throws before the app mounts when the server is reached over plain HTTP.
// getRandomValues is available everywhere.
function uuidV4(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function browserDeviceId(
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): string {
  const kept = storage.getItem(KEY);
  if (kept !== null && kept !== '') return kept;
  const made = uuidV4();
  storage.setItem(KEY, made);
  return made;
}
