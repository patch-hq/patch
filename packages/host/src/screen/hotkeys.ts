// The Patch app's own shortcuts, which reach it whatever app is in front (spec/02 § Screen control — The Patch app).

import { patchHotkeys } from '@patch/wire';
import { MODIFIERS } from './linux/keys.js';

const EITHER = process.platform === 'darwin' ? 'super' : 'ctrl';
const ALIASES: Record<string, string> = {
  ...MODIFIERS,
  commandorcontrol: EITHER,
  cmdorctrl: EITHER,
  altgr: 'alt',
  return: 'enter',
  esc: 'escape',
};

/** A chord however it is written: each part by one name, in one order. */
const canonical = (chord: string): string =>
  [
    ...new Set(
      chord
        .split('+')
        .map((part) => (part === ' ' ? 'space' : part.trim().toLowerCase()))
        .filter((part) => part !== '')
        .map((part) => ALIASES[part] ?? part),
    ),
  ]
    .sort()
    .join('+');

const HOTKEYS: ReadonlySet<string> = new Set(patchHotkeys(process.env).map(canonical));

export const isPatchHotkey = (chord: string): boolean => HOTKEYS.has(canonical(chord));
