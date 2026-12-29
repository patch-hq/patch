// Words dictated into a Pad whose editor is not on screen. They are kept on the phone until the
// editor is back to take them (spec/07 § Dictation into the composer — When the input is off screen).

import { store } from './credential';

const PREFIX = 'patch.pad.words:';

export function holdPadWords(padId: string, words: string): void {
  const held = store().getString(PREFIX + padId);
  store().set(PREFIX + padId, held === undefined ? words : `${held} ${words}`);
}

/** The words held for `padId`, which are then the caller's to land. */
export function takePadWords(padId: string): string | undefined {
  const held = store().getString(PREFIX + padId);
  if (held !== undefined) store().remove(PREFIX + padId);
  return held;
}
