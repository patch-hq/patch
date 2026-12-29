import { errorCopy } from '@patch/wire';
import { platform } from '../platform.js';

/**
 * The device refusing to store is one cause, however many keystrokes, saves and sends meet it. It is said once, and
 * again only after storage has worked in between. What the person pressed Send on is always said, so a message that
 * was not kept is never silent.
 */
let said = false;

/** Storage took a write: the next refusal is news again. */
export const storageWorked = (): void => {
  said = false;
};

/** A draft the device could not keep: said once per refusal streak. */
export function draftRefused(err: unknown, title: 'draftNotSaved' | 'draftNotSavedToServer'): void {
  if (said) return;
  said = true;
  platform().toast.error(errorCopy.title(title), { detail: err as Error });
}

/** A change or message the person made that the device could not keep: always said. */
export function sendRefused(err: unknown): void {
  said = true;
  platform().toast.error(errorCopy.failed('send'), { detail: err as Error });
}
