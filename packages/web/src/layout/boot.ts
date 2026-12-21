// Boot: read the saved layout and the URL once, then start the outputs
// (address bar, storage). After this the layout store is the only source of truth.
import { errorCopy } from '@patch/wire';
import { openPath } from '../lib/open.js';
import type { Layout } from '../model/types.js';
import { emptyLayout } from '../model/workspace.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import { LAYOUT_KEY, LAYOUT_KEY_V2, LAYOUT_KEY_V3, loadLayout, saveLayout } from './persist.js';
import { LayoutCorruptError } from './read.js';
import { APP_BASE, startUrlOutput } from './url.js';

/** Windows that draw no layout. */
const BARE_PATHS = ['/menubar', '/voice-overlay', '/sidebar-window', '/welcome', '/connect'];

export const isBarePath = (path: string): boolean => BARE_PATHS.includes(path);

/** The path inside the app: the URL without the router's basename. */
export function appPath(loc: Pick<Location, 'pathname' | 'search'>): string {
  const path = loc.pathname.startsWith(APP_BASE)
    ? loc.pathname.slice(APP_BASE.length)
    : loc.pathname;
  return `${path || '/'}${loc.search}`;
}

function readSaved(): Layout {
  try {
    return loadLayout(localStorage);
  } catch (err) {
    if (!(err instanceof LayoutCorruptError)) throw err;
    console.error(err.message, { path: err.path, value: err.value });
    useUiStore.getState().pushError(errorCopy.title('layoutUnreadable'), {
      detail: "The saved tab layout couldn't be read and was reset.",
    });
    return emptyLayout();
  }
}

function openStartPath(path: string): void {
  try {
    openPath(path);
  } catch (err) {
    console.error(err);
    useUiStore.getState().pushError(errorCopy.title('pageNotFound'), {
      detail: err as Error,
    });
  }
}

/** Save the layout whenever anything that persists changes. */
export const persistOnChange = (): (() => void) =>
  useLayoutStore.subscribe((state, prev) => {
    if (
      state.root !== prev.root ||
      state.focusedGroupId !== prev.focusedGroupId ||
      state.workspaces !== prev.workspaces ||
      state.history !== prev.history
    ) {
      saveLayout(localStorage, state);
    }
  });

/**
 * Install the layout and open the URL's page into it. A tab window (`tabWindow=1`)
 * starts empty and never saves. Returns what stops the outputs.
 */
export function bootLayout(loc: Pick<Location, 'pathname' | 'search'> = location): () => void {
  const path = appPath(loc);
  const { pathname, searchParams } = new URL(path, 'http://patch.local');
  if (isBarePath(pathname)) return () => {};
  const tabWindow = searchParams.get('tabWindow') === '1';
  const migrating =
    !tabWindow &&
    !localStorage.getItem(LAYOUT_KEY) &&
    (!!localStorage.getItem(LAYOUT_KEY_V3) || !!localStorage.getItem(LAYOUT_KEY_V2));
  useLayoutStore.getState().load(tabWindow ? emptyLayout() : readSaved());
  if (migrating) saveLayout(localStorage, useLayoutStore.getState());
  if (pathname !== '/') {
    // The address is a choice: the other surfaces' launch snapshot (spec/05 § Handover) is for a launch without one.
    useViewPositionStore.setState({ launchTarget: true });
    openStartPath(path);
  }
  const stops = [startUrlOutput()];
  if (!tabWindow) stops.push(persistOnChange());
  return () => stops.forEach((stop) => stop());
}

/** Leave a bare screen for the app: boot it as if the window had been opened at `path`. */
export const enterApp = (path: string): (() => void) =>
  bootLayout({ pathname: `${APP_BASE}${path}`, search: '' });
