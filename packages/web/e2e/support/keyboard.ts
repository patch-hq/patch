import type { Page } from '@playwright/test';

// The browser under test runs on the machine running Playwright, so the
// keyboard the app names in tooltips is this machine's. Specs press chords with
// `ControlOrMeta+…` and expect labels from `chordLabel`, never a literal platform.
const MAC = process.platform === 'darwin';

/** The tooltip text for a chord whose first modifier is ⌘ / Ctrl. */
export function chordLabel(key: string, mods: { alt?: boolean; shift?: boolean } = {}): string {
  if (MAC) return `⌘${mods.alt ? '⌥' : ''}${mods.shift ? '⇧' : ''}${key}`;
  return ['Ctrl', mods.alt && 'Alt', mods.shift && 'Shift', key].filter(Boolean).join('+');
}

/** How the send button's tooltip names the plain Enter key. */
export const ENTER_LABEL = MAC ? '↵' : 'Enter';

/**
 * Tap ⌘ / Ctrl + a letter as a person does: down, then up 50 ms later BY THE
 * EVENTS' OWN CLOCK. `keyboard.press` sends the keyup only once the page has
 * handled the keydown, so on a loaded runner the two were seconds apart and the
 * tap read as a hold (which commits on release). The app times a hold by the
 * events' `timeStamp`, and this sets them.
 */
export async function tapModChord(
  page: Page,
  code: `Key${string}`,
  mods: { shift?: boolean; alt?: boolean } = {},
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const modifiers = (mods.alt ? 1 : 0) | (MAC ? 4 : 2) | (mods.shift ? 8 : 0);
  const letter = code.slice(3);
  const key = mods.shift ? letter : letter.toLowerCase();
  const base = { modifiers, key, code, windowsVirtualKeyCode: letter.charCodeAt(0) };
  const at = Date.now() / 1000;
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, timestamp: at });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, timestamp: at + 0.05 });
  await cdp.detach();
}
