// UpdateBanner: the one prompt Patch ever shows about updating (spec/11 §
// One update switch). A view, nothing more. In the desktop shell, the shell owns
// the question "is there something to restart for" (packages/desktop/src/updater.ts)
// and sends one `restart` state; the page only tells the shell when it is itself
// behind the server. In a browser the page owns its own staleness and Restart
// reloads it.
//
// Hosts and the server never prompt. Not dismissible and never on a timer:
// ignoring it is a supported outcome.

import { useEffect, useState, type JSX } from 'react';
import {
  getDesktopBridge,
  useDesktopUpdaterState,
  useLogUpdateBanner,
  type RestartState,
} from '../lib/desktopBridge.js';
import { Banner, type BannerTone } from './Banner.js';
import { reloadNow } from '../lib/liveUpdate.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

export const UPDATE_READY_TITLE = 'A new version of Patch is ready.';
export const UPDATE_READY_DETAIL = 'Restarting takes a few seconds, and your chats keep running.';
export const UPDATE_FAILED_TITLE = "Patch didn't restart.";
export const UPDATE_INSTALLING_TITLE = 'Restarting Patch…';
export const UPDATE_INSTALLING_DETAIL = 'Patch will reopen in a few seconds.';

/**
 * Squirrel's refusal when the running app's id differs from the id of the build
 * it downloaded (docs/desktop-packaging.md § Changing the app id). Quitting and
 * reopening cannot fix it: the old binary can never install a new-id build.
 */
export function isAppIdMismatch(installError: string | null): boolean {
  return installError !== null && /Could not locate update bundle for/i.test(installError);
}

export const APP_ID_MISMATCH_DETAIL =
  'This copy of Patch is from before the app was renamed and cannot update itself. Install the latest Patch once from the download page. Your chats keep running.';

/** What to do after a failed restart, for where this window is running. */
export function failedDetail(
  where: 'mac' | 'desktop' | 'browser',
  installError: string | null = null,
): string {
  if (isAppIdMismatch(installError)) return APP_ID_MISMATCH_DETAIL;
  if (where === 'browser') return 'To finish updating, refresh this page. Your chats keep running.';
  if (where === 'mac')
    return 'To finish updating, quit Patch with ⌘Q and open it again. Your chats keep running.';
  return 'To finish updating, quit Patch and open it again. Your chats keep running.';
}

/**
 * Mirrors `updateUrgency` in packages/desktop/src/updater.ts: the dot goes from
 * quiet to amber to red the longer an update waits. Duplicated rather than
 * imported because the web bundle must not depend on the desktop package.
 */
const URGENCY_DUE_MS = 8 * 60 * 60 * 1000;
const URGENCY_OVERDUE_MS = 3 * 24 * 60 * 60 * 1000;

export type UpdateUrgency = 'none' | 'ready' | 'due' | 'overdue';

export function updateUrgency(staleSince: string | null, now: number): UpdateUrgency {
  if (staleSince === null) return 'none';
  const since = Date.parse(staleSince);
  if (Number.isNaN(since)) return 'ready';
  const age = now - since;
  if (age >= URGENCY_OVERDUE_MS) return 'overdue';
  if (age >= URGENCY_DUE_MS) return 'due';
  return 'ready';
}

function whereRunning(hasShell: boolean): 'mac' | 'desktop' | 'browser' {
  if (!hasShell) return 'browser';
  return /Mac/i.test(navigator.platform) ? 'mac' : 'desktop';
}

/** Colour is the escalation: a fresh update is information, a day-old one a warning, a three-day-old or failed one an error. */
const TONE: Record<UpdateUrgency | RestartState, BannerTone> = {
  none: 'info',
  ready: 'info',
  installing: 'info',
  preparing: 'info',
  due: 'warn',
  overdue: 'danger',
  failed: 'danger',
};

export function UpdateBanner(): JSX.Element | null {
  const shell = useDesktopUpdaterState();
  const webStaleSince = useWebUpdateStore((s) => s.staleSince);
  const [now, setNow] = useState(() => Date.now());
  const bridge = getDesktopBridge();

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5 * 60_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (!bridge) return;
    if (bridge.pageStale) bridge.pageStale(webStaleSince);
    // Shells up to 1.1.2901 take "a deploy landed" instead of the page's state.
    // Delete this branch once the oldest supported shell has `pageStale`.
    else if (webStaleSince !== null) bridge.checkForUpdateNow?.();
  }, [bridge, webStaleSince]);

  // Shells up to 1.1.2901 send no `restart`: a staged build, or a page behind, is ready.
  // Delete the fallback with the branch above.
  const restart: RestartState = bridge
    ? shell === null
      ? 'none'
      : (shell.restart ?? (shell.downloaded || webStaleSince !== null ? 'ready' : 'none'))
    : webStaleSince !== null
      ? 'ready'
      : 'none';
  const staleSince = shell?.staleSince ?? webStaleSince;
  const urgency = updateUrgency(staleSince, now);
  const installError = shell?.lastErrorKind === 'install' ? shell.lastError : null;
  const text: Record<RestartState, readonly [string | null, string]> = {
    ready: [UPDATE_READY_TITLE, UPDATE_READY_DETAIL],
    // Shells before the app carried its screens still send this; a download in flight shows nothing.
    preparing: [null, ''],
    installing: [UPDATE_INSTALLING_TITLE, UPDATE_INSTALLING_DETAIL],
    failed: [UPDATE_FAILED_TITLE, failedDetail(whereRunning(bridge !== undefined), installError)],
    none: [null, ''],
  };
  const [title, detail] = text[restart];

  useLogUpdateBanner(bridge ? 'desktop' : 'web', title);
  if (title === null) return null;

  const press = (): void => {
    // A shell that carries its screens decides what Restart does: relaunch into a new app, or run new screens.
    if (bridge?.installUpdate && (shell?.downloaded || bridge.updateWebBundle))
      bridge.installUpdate();
    else reloadNow();
  };
  const canPress = restart === 'ready' || (restart === 'failed' && !isAppIdMismatch(installError));

  return (
    <Banner
      tone={TONE[restart === 'ready' ? urgency : restart]}
      className="banner-shell"
      testId="update-banner"
      data-urgency={urgency}
      actions={
        <button
          type="button"
          className="btn btn-sm"
          data-testid="update-banner-restart"
          disabled={!canPress}
          onClick={press}
        >
          {restart === 'installing'
            ? 'Restarting…'
            : restart === 'failed'
              ? 'Try again'
              : 'Restart'}
        </button>
      }
    >
      <b>{title}</b> <span data-testid="update-banner-detail">{detail}</span>
    </Banner>
  );
}
