// The status-bar ready chip (spec/15 § Ready chip). While any chat is ready for
// the user — the same set as the Chats tab's Unread view (`needsAttention`:
// finished and unread, waiting on them, failed, or reported) — one ongoing
// notification asks Android 16 to show "N ready" as a chip by the clock. None
// ready, no notification. Read state is this phone's own (`lastReadSeq`), so
// the chip agrees with this phone's list, not the web's.
//
// Two ways it stays current: with the app running, a store subscription; with
// the app put away, a chat push wakes the background task (lib/handover.ts),
// which re-fetches the roster and redraws.

import { NativeModules, Platform } from 'react-native';
import { errorCopy } from '@patch/wire';
import { deriveChatTitle } from './labels';
import { needsAttention, sortAttentionQueue } from './attentionQueue';
import { notificationsOff } from './notificationsMaster';
import { refreshRoster } from './rosterRefresh';
import { sectionOf } from './chatSearch';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { deriveBadge } from '../stores/types';
import type { ChatRow } from '../stores/types';

export interface ReadyChipContent {
  /** The chip's own words, e.g. `2 ready`. */
  chip: string;
  title: string;
  text: string;
  /** Where a tap goes: the chat itself when there is one, else the Unread view. */
  link: string;
}

/** Chats in the inbox the user has something to look at in. Archived, hidden, snoozed and the Manager are not. */
export function readyChats(chats: Record<string, ChatRow>, now: number = Date.now()): ChatRow[] {
  return sortAttentionQueue(
    Object.values(chats).filter((r) => {
      const section = sectionOf(r, now);
      return (section === 'folders' || section === 'pinned') && needsAttention(r);
    }),
  );
}

function why(row: ChatRow): string {
  const badge = deriveBadge(row);
  if (badge === 'permission') return 'Waiting on you';
  if (badge === 'errored') return 'Failed';
  return 'Ready';
}

/** What the chip and its notification say, or null when nothing is ready. */
export function readyChipContent(rows: readonly ChatRow[]): ReadyChipContent | null {
  const first = rows[0];
  if (first === undefined) return null;
  const chip = `${rows.length} ready`;
  if (rows.length === 1) {
    return {
      chip,
      title: deriveChatTitle(first),
      text: why(first),
      link: `patch://chats/${encodeURIComponent(first.chatId)}`,
    };
  }
  return {
    chip,
    title: `${rows.length} chats ready`,
    text: rows.map((r) => deriveChatTitle(r)).join(' · '),
    link: 'patch://chats?view=unread',
  };
}

interface ReadyChipNative {
  show(chip: string, title: string, text: string, link: string): Promise<{ promoted: boolean }>;
  clear(): Promise<void>;
}

function native(): ReadyChipNative {
  const mod = (NativeModules as Record<string, unknown>)['PatchReadyChip'] as
    | ReadyChipNative
    | undefined;
  if (!mod) {
    throw new Error(
      'PatchReadyChip native module missing — is PatchReadyChipPackage registered and the prebuild current?',
    );
  }
  return mod;
}

let lastKey: string | null = null;
let warnedNotPromoted = false;
let chain: Promise<void> = Promise.resolve();

function keyOf(c: ReadyChipContent | null): string {
  return c === null ? '' : `${c.chip}\n${c.title}\n${c.text}\n${c.link}`;
}

/** Draw the chip for the store as it stands now. Calls are serialised so a clear can never land before an older show. */
export function syncReadyChip(): Promise<void> {
  // A Live Update is Android's; iOS has no such chip.
  if (Platform.OS !== 'android') return chain;
  const content = notificationsOff()
    ? null
    : readyChipContent(readyChats(useChatStore.getState().chats));
  const key = keyOf(content);
  if (key === lastKey) return chain;
  lastKey = key;
  chain = chain.then(async () => {
    try {
      if (content === null) {
        await native().clear();
        return;
      }
      const { promoted } = await native().show(
        content.chip,
        content.title,
        content.text,
        content.link,
      );
      if (!promoted && !warnedNotPromoted && Number(Platform.Version) >= 36) {
        warnedNotPromoted = true;
        useUiStore.getState().pushError(errorCopy.title('readyChipOff'), {
          detail: 'Turn on Live Updates in Patch’s notification settings',
        });
      }
    } catch (e) {
      lastKey = null; // try again on the next change
      // Nothing the user can do about a native chip failure: log it, no toast.
      console.error(`ready chip failed: ${(e as Error).message}`);
    }
  });
  return chain;
}

/** Keep the chip in step with the store while the app runs. Returns the unsubscribe. */
export function startReadyChip(): () => void {
  void syncReadyChip();
  return useChatStore.subscribe((s, prev) => {
    if (s.chats !== prev.chats) void syncReadyChip();
  });
}

/** A chat push reached the put-away app: re-read the roster, then redraw. */
export async function refreshReadyChip(): Promise<void> {
  await refreshRoster();
  await syncReadyChip();
}

/** Test seam: forget what was last drawn. */
export function _resetReadyChip(): void {
  lastKey = null;
  warnedNotPromoted = false;
  chain = Promise.resolve();
}
