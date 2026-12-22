import { useNavStore } from '@patch/client';
import type { Intent } from '../model/place.js';
import { openRef } from '../lib/open.js';

/** Open `path` on `hostId` as a tab: `line` scrolls to it, `intent` is how the opening rules place it. */
export function openFile(
  hostId: string,
  path: string,
  { line, intent = 'open' }: { line?: number; intent?: Intent } = {},
): void {
  useNavStore.getState().noteOpened(hostId, path);
  openRef(
    { kind: 'file', hostId, path, ...(line !== undefined ? { line: String(line) } : {}) },
    intent,
  );
}
