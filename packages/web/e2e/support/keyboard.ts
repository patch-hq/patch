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
