// Key names → what xdotool and the portal want. Names follow the tools' own (`Meta+c`, `Enter`).

export type Modifier = 'super' | 'ctrl' | 'shift' | 'alt';

export const MODIFIERS: Record<string, Modifier> = {
  meta: 'super',
  super: 'super',
  win: 'super',
  windows: 'super',
  cmd: 'super',
  command: 'super',
  control: 'ctrl',
  ctrl: 'ctrl',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
};

/** Canonical X keysym names for the keys people name differently. */
const NAMED: Record<string, string> = {
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'BackSpace',
  delete: 'Delete',
  del: 'Delete',
  space: 'space',
  home: 'Home',
  end: 'End',
  insert: 'Insert',
  pageup: 'Prior',
  page_up: 'Prior',
  prior: 'Prior',
  pagedown: 'Next',
  page_down: 'Next',
  next: 'Next',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  capslock: 'Caps_Lock',
  menu: 'Menu',
  printscreen: 'Print',
};

const KEYSYM_VALUE: Record<string, number> = {
  BackSpace: 0xff08,
  Tab: 0xff09,
  Return: 0xff0d,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  Left: 0xff51,
  Up: 0xff52,
  Right: 0xff53,
  Down: 0xff54,
  Prior: 0xff55,
  Next: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  Menu: 0xff67,
  Print: 0xff61,
  Caps_Lock: 0xffe5,
  space: 0x20,
};
const MODIFIER_KEYSYM: Record<Modifier, number> = {
  shift: 0xffe1,
  ctrl: 0xffe3,
  alt: 0xffe9,
  super: 0xffeb,
};

export interface Chord {
  mods: Modifier[];
  /** An X keysym name (`Return`, `c`, `F5`) or `U<hex>` for a character with no name. */
  key: string;
}

export class KeyNameError extends Error {
  constructor(name: string, why: string) {
    super(`cannot press "${name}": ${why}`);
    this.name = 'KeyNameError';
  }
}

function keyName(part: string, whole: string): { key: string; shift: boolean } {
  const lower = part.toLowerCase();
  const named = NAMED[lower];
  if (named) return { key: named, shift: false };
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return { key: `F${lower.slice(1)}`, shift: false };
  const chars = [...part];
  if (chars.length === 1) {
    const ch = chars[0] as string;
    if (/[a-z0-9]/.test(ch)) return { key: ch, shift: false };
    if (/[A-Z]/.test(ch)) return { key: ch.toLowerCase(), shift: true };
    return {
      key: `U${(ch.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}`,
      shift: false,
    };
  }
  throw new KeyNameError(whole, `unknown key "${part}"`);
}

/** `"Meta+c"` → `{ mods: ['super'], key: 'c' }`. A lone `+` is the plus key. */
export function parseChord(spec: string): Chord {
  if (spec.trim() === '') throw new KeyNameError(spec, 'empty key');
  const parts = spec === '+' ? ['+'] : spec.split(/\+(?=.)/);
  const last = parts.pop() as string;
  const mods: Modifier[] = [];
  let shift = false;
  for (const p of parts) {
    const m = MODIFIERS[p.trim().toLowerCase()];
    if (!m) throw new KeyNameError(spec, `unknown modifier "${p}"`);
    if (!mods.includes(m)) mods.push(m);
  }
  const lastMod = MODIFIERS[last.trim().toLowerCase()];
  if (lastMod && parts.length === 0 && last.length > 1) {
    return {
      mods: [],
      key: { super: 'Super_L', ctrl: 'Control_L', shift: 'Shift_L', alt: 'Alt_L' }[lastMod],
    };
  }
  const k = keyName(last, spec);
  shift = k.shift;
  if (shift && !mods.includes('shift')) mods.push('shift');
  return { mods, key: k.key };
}

/** The xdotool `key` argument for a chord: `super+c`, `ctrl+shift+Return`. */
export function xdotoolChord(c: Chord): string {
  return [...c.mods, c.key].join('+');
}

/** X keysym number for a keysym name, for the portal's NotifyKeyboardKeysym. */
export function keysymNumber(key: string): number {
  const known = KEYSYM_VALUE[key];
  if (known !== undefined) return known;
  const f = /^F(\d+)$/.exec(key);
  if (f) return 0xffbe + Number(f[1]) - 1;
  const u = /^U([0-9A-F]{4,6})$/.exec(key);
  if (u) {
    const cp = parseInt(u[1] as string, 16);
    return cp >= 0x20 && cp <= 0x7e ? cp : cp >= 0xa0 && cp <= 0xff ? cp : 0x01000000 + cp;
  }
  if (key.length === 1) return key.codePointAt(0) as number;
  throw new KeyNameError(key, 'no keysym number for it');
}

export function modifierKeysym(m: Modifier): number {
  return MODIFIER_KEYSYM[m];
}

/** A character typed as text, as a keysym name (newline is Return, tab is Tab). */
export function charKey(ch: string): string {
  if (ch === '\n' || ch === '\r') return 'Return';
  if (ch === '\t') return 'Tab';
  if (ch === ' ') return 'space';
  const k = keyName(ch, ch);
  return k.key;
}

/** A character needs Shift when typed as a capital letter. */
export function charNeedsShift(ch: string): boolean {
  return /[A-Z]/.test(ch);
}
