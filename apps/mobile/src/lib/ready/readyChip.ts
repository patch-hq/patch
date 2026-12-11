// The status-bar chip (spec/15 § Ready chip): one ongoing notification asking
// Android 16 to show "N ready" beside the clock.

import { Platform } from 'react-native';
import { errorCopy } from '@patch/wire';
import { notificationsOff } from '../notificationsMaster';
import { requireNative } from '../nativeModule';
import { deriveChatTitle } from '../labels';
import { useUiStore } from '../../stores/uiStore';
import type { ChatRow } from '../../stores/types';
import { READY_LABEL, readyState } from './rowState';
import type { Drawing } from './readySurfaces';

interface PatchReadyChip {
  show(chip: string, title: string, text: string, link: string): Promise<{ promoted: boolean }>;
  clear(): Promise<void>;
}

/** Chat names listed in the chip's text before "+N". */
const NAMES_SHOWN = 4;

let warnedNotPromoted = false;

function names(rows: readonly ChatRow[]): string {
  const shown = rows.slice(0, NAMES_SHOWN).map(deriveChatTitle);
  const more = rows.length - shown.length;
  return (more > 0 ? [...shown, `+${more}`] : shown).join(' · ');
}

export function readyChip(rows: readonly ChatRow[]): Drawing {
  const failed = 'readyChipFailed';
  const first = notificationsOff() ? undefined : rows[0];
  if (first === undefined) {
    return { key: '', failed, draw: () => requireNative<PatchReadyChip>('PatchReadyChip').clear() };
  }
  const one = rows.length === 1;
  const chip = `${rows.length} ready`;
  const title = one ? deriveChatTitle(first) : `${rows.length} chats ready`;
  const text = one ? READY_LABEL[readyState(first)] : names(rows);
  // The Chats tab's Unread view when several are ready; the chat itself when one is.
  const link = one
    ? `patch://chats/${encodeURIComponent(first.chatId)}`
    : 'patch://chats?view=unread';
  return {
    key: [chip, title, text, link].join('\n'),
    failed,
    async draw() {
      const { promoted } = await requireNative<PatchReadyChip>('PatchReadyChip').show(
        chip,
        title,
        text,
        link,
      );
      if (!promoted && !warnedNotPromoted && Number(Platform.Version) >= 36) {
        warnedNotPromoted = true;
        useUiStore.getState().pushError(errorCopy.title('readyChipOff'), {
          detail: 'Turn on Live Updates in Patch’s notification settings',
        });
      }
    },
  };
}

/** Test seam: the once-only Live Updates warning starts over. */
export function _resetReadyChip(): void {
  warnedNotPromoted = false;
}
