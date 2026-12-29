// The one owner of everything outside the app that shows chats (spec/15 § Ready
// chip, § Home-screen widgets): the status-bar chip and the widgets. Ready is the
// Unread view's set over the inbox, from the roster index. Each surface says what
// it would draw; one is drawn only when that differs from the last draw. Draws are
// serialised, so a clear can never land before an older show.
//
// Two triggers: with the app running, the roster index's `home` channel; with
// the app put away, a chat push wakes the background task (lib/handover.ts),
// which re-reads the roster. The notifications master switch calls `sync` too.

import { Platform } from 'react-native';
import { errorCopy } from '@patch/wire';
import { refreshRoster, useRosterAnswered } from '../rosterRefresh';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { roster, subscribe } from '../../stores/rosterIndex';
import { useUiStore } from '../../stores/uiStore';
import { readyChip } from './readyChip';
import { homeWidgets } from './homeWidgets';
import { refreshWaitingAsks, waitingAsks } from './waitingAsks';

export interface Drawing {
  /** Equal keys draw the same thing. */
  key: string;
  failed: 'readyChipFailed' | 'homeWidgetsFailed';
  draw(): Promise<void>;
}

const drawn: Record<Drawing['failed'], string | null> = {
  readyChipFailed: null,
  homeWidgetsFailed: null,
};
let chain: Promise<void> = Promise.resolve();

function rowsOf(ids: readonly string[]): ChatRow[] {
  const { chats } = useChatStore.getState();
  return ids.map((id) => chats[id]!);
}

function draw(drawing: Drawing): void {
  const { key, failed } = drawing;
  if (key === drawn[failed]) return;
  drawn[failed] = key;
  chain = chain.then(async () => {
    if (drawn[failed] !== key) return; // a later draw replaces it
    try {
      await drawing.draw();
    } catch (e) {
      drawn[failed] = null; // try again on the next change
      useUiStore.getState().pushError(errorCopy.title(failed), { detail: e as Error });
    }
  });
}

/** Redraw every surface whose content changed. */
export async function syncReadySurfaces(): Promise<void> {
  // Live Updates and app widgets are Android's.
  if (Platform.OS !== 'android') return;
  const rows = rowsOf(roster.home());
  const drawWidgets = (): void => {
    const { answered } = useRosterAnswered.getState();
    draw(homeWidgets({ rows, asks: waitingAsks(), answered }));
  };
  draw(readyChip(rowsOf(roster.ready())));
  drawWidgets();
  if (await refreshWaitingAsks(rows)) drawWidgets();
  await chain;
}

/** Keep the surfaces in step with the roster while the app runs. Returns the unsubscribe. */
export function startReadySurfaces(): () => void {
  const sync = (): void => void syncReadySurfaces();
  sync();
  const offs = [
    subscribe('home', sync),
    useRosterAnswered.subscribe(sync),
    // Pairing and signing out.
    usePresenceStore.subscribe((s, prev) => {
      if (s.connection !== prev.connection) sync();
    }),
  ];
  return () => offs.forEach((off) => off());
}

/** A chat push reached the put-away app: re-read the roster, then redraw. */
export async function refreshReadySurfaces(): Promise<void> {
  await refreshRoster();
  await syncReadySurfaces();
}

/** Test seam: forget what was last drawn. */
export function _resetReadySurfaces(): void {
  drawn.readyChipFailed = drawn.homeWidgetsFailed = null;
  chain = Promise.resolve();
}
