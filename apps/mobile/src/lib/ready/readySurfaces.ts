// The one owner of every surface that shows the ready set (spec/15 § Ready chip,
// § Home-screen widgets): the status-bar chip and the Unread widget. Ready is the
// Unread view's set over the inbox, from the roster index. Each surface says what
// it would draw for the set; one is drawn only when that differs from the last
// draw. Draws are serialised, so a clear can never land before an older show.
//
// Two triggers: with the app running, the roster index's `ready` channel; with
// the app put away, a chat push wakes the background task (lib/handover.ts),
// which re-reads the roster. The notifications master switch calls `sync` too.

import { Platform } from 'react-native';
import { errorCopy } from '@patch/wire';
import { refreshRoster } from '../rosterRefresh';
import { useChatStore } from '../../stores/chatStore';
import { roster, subscribe } from '../../stores/rosterIndex';
import { useUiStore } from '../../stores/uiStore';
import type { ChatRow } from '../../stores/types';
import { readyChip } from './readyChip';
import { readyWidget } from './readyWidget';

export interface Drawing {
  /** Equal keys draw the same thing. */
  key: string;
  failed: 'readyChipFailed' | 'readyWidgetFailed';
  draw(): Promise<void>;
}

const SURFACES: readonly ((rows: readonly ChatRow[]) => Drawing)[] = [readyChip, readyWidget];

const drawn: (string | null)[] = SURFACES.map(() => null);
let chain: Promise<void> = Promise.resolve();

function readyRows(): ChatRow[] {
  const { chats } = useChatStore.getState();
  return roster
    .ready()
    .map((id) => chats[id]!)
    .sort((a, b) => b.lastUserActivity - a.lastUserActivity);
}

/** Redraw every surface whose content changed. */
export function syncReadySurfaces(): Promise<void> {
  // Live Updates and app widgets are Android's.
  if (Platform.OS !== 'android') return chain;
  const rows = readyRows();
  SURFACES.forEach((surface, i) => {
    const drawing = surface(rows);
    if (drawing.key === drawn[i]) return;
    drawn[i] = drawing.key;
    chain = chain.then(async () => {
      try {
        await drawing.draw();
      } catch (e) {
        drawn[i] = null; // try again on the next change
        useUiStore
          .getState()
          .pushError(errorCopy.title(drawing.failed), { detail: (e as Error).message });
      }
    });
  });
  return chain;
}

/** Keep the surfaces in step with the roster while the app runs. Returns the unsubscribe. */
export function startReadySurfaces(): () => void {
  void syncReadySurfaces();
  return subscribe('ready', () => void syncReadySurfaces());
}

/** A chat push reached the put-away app: re-read the roster, then redraw. */
export async function refreshReadySurfaces(): Promise<void> {
  await refreshRoster();
  await syncReadySurfaces();
}

/** Test seam: forget what was last drawn. */
export function _resetReadySurfaces(): void {
  drawn.fill(null);
  chain = Promise.resolve();
}
