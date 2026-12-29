import { errorCopy } from '@patch/wire';
import { platform } from '../platform.js';
import { hasDraftText } from './text.js';

/**
 * A write of this device lost to a newer edit made elsewhere, and what the server holds replaces what is here. Nothing
 * typed vanishes without a trace: the text it replaces is said, with a way to put it back, as a new edit, under
 * whatever is there by then.
 */
export function sayReplaced(displaced: string | undefined, restore: () => void): void {
  if (displaced === undefined || !hasDraftText(displaced)) return;
  platform().toast.error(errorCopy.title('draftReplaced'), {
    detail: displaced,
    action: { label: 'Put back', run: restore },
  });
}
