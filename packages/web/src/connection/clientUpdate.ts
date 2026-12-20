// What this page does when the server cannot be used as it is. A stale bundle is the usual cause, and
// reloading fetches the current one; a page that IS the server's bundle gains nothing from a reload.

import type { ClientUpdate } from '@patch/client';
import { __resetReloadGuardForTests, reloadForCurrentBundle } from '../lib/clientTooOld.js';
import { getAutoUpdateHosts } from '../lib/autoUpdatePref.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { runningBundle } from '../lib/liveUpdate.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

/** The bundle the server said it serves on the last `auth.ok`. */
let serverBundle: string | null = null;
let reloading = false;
let bannerStaged = false;

export function noteServerBundle(hash: string | null | undefined): void {
  serverBundle = hash ?? null;
}

/**
 * This page cannot work with what it received. With "update automatically" off nothing reloads without
 * the banner's button; otherwise it reloads once, and a reload that did not fix it is not repeated.
 */
function reloadOnWireMismatch(detail: string): void {
  if (reloading) return;
  if (!getAutoUpdateHosts()) {
    if (bannerStaged && useWebUpdateStore.getState().staleSince !== null) return;
    bannerStaged = true;
    console.error(`[patch] wire: ${detail} — update automatically is off, waiting for Reload`);
    useWebUpdateStore.getState().setAvailable('wire-mismatch');
    return;
  }
  reloading = true;
  console.error(`[patch] wire: ${detail} — reloading to pick up the current bundle`);
  if (reloadForCurrentBundle() === 'loop-guard') {
    console.error(`[patch] wire: ${detail} — a reload did not fix it`);
    useWebUpdateStore.getState().setAvailable('wire-mismatch');
  }
}

/**
 * The server refused this page's hello as too old. The desktop app carries its screens, so reloading
 * brings back the same ones: it fetches the server's instead and reloads onto them.
 */
function tooOld(): { retryMs: null } {
  const bridge = getDesktopBridge();
  if (bridge?.updateWebBundle) {
    void bridge.updateWebBundle().then(
      (result) => {
        if (result === 'current') usePresenceStore.getState().setUpdateNeeded('shell');
      },
      (err: unknown) => {
        console.error("updating the app's screens failed", err);
        usePresenceStore.getState().setUpdateNeeded('bundle');
      },
    );
  } else if (reloadForCurrentBundle() !== 'reloading') {
    usePresenceStore.getState().setUpdateNeeded(bridge ? 'shell' : 'bundle');
  }
  return { retryMs: null };
}

export const webClientUpdate: ClientUpdate = {
  tooOld,
  unreadable(error, type) {
    const running = runningBundle();
    if (serverBundle === null || running === null || running !== serverBundle) {
      reloadOnWireMismatch(`malformed wire event: ${error.message}`);
      return null;
    }
    return {
      detail: `A ${type} message could not be read: ${error.message}. This app is current with the server, so the host that sent it is probably on a different version; it updates on its own.`,
    };
  },
  storeFailed: reloadOnWireMismatch,
};

/** Test seam: clear reload-guard state between cases. */
export function __resetClientUpdateForTests(): void {
  reloading = false;
  bannerStaged = false;
  serverBundle = null;
  __resetReloadGuardForTests();
}
