import { beforeEach, vi } from 'vitest';

/** These tests press chords as written, in ⌘: the keyboard they run on is a Mac's. */
export function onMacKeyboard(): void {
  beforeEach(() => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  });
}
