// The URL is output: whatever the focused group's active tab shows. Nothing reads it back after boot.
import { pathOf } from './tabKinds.js';
import { focusedRef } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';

/** The router's basename: the app is served under it. */
export const APP_BASE = '/app';

/** Window-mode parameters outlive navigation: a reload must stay the kind of window it is. */
const WINDOW_PARAMS = ['tabWindow', 'sidebar', 'capture'];

/** The address a ref lives at, for anchors; clicks open it through `openRef` instead of following it. */
export const hrefOf = (ref: Ref, seq?: number): string =>
  `${APP_BASE}${pathOf(ref)}${seq === undefined ? '' : `?seq=${seq}`}`;

function write(): void {
  const ref = focusedRef(useLayoutStore.getState());
  const target = new URL(ref ? pathOf(ref) : '/', location.origin);
  const here = new URLSearchParams(location.search);
  for (const key of WINDOW_PARAMS) {
    const value = here.get(key);
    if (value !== null) target.searchParams.set(key, value);
  }
  history.replaceState(null, '', `${APP_BASE}${target.pathname}${target.search}`);
}

/** Mirror the focused tab into the address bar, now and on every change to it. */
export function startUrlOutput(): () => void {
  write();
  return useLayoutStore.subscribe((state, prev) => {
    if (focusedRef(state) !== focusedRef(prev)) write();
  });
}
