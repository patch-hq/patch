// Handover between surfaces (spec/05 § Handover). One rule: this surface only
// changes screen while the user is not looking at it. A position from another
// surface is applied the moment it arrives if this window is hidden or not
// focused, so coming back finds it already there; one that arrives while the
// window is in use is dropped. This surface reports the page and chat position
// only when they change, and once more as the user leaves the window.

import {
  usePresenceStore,
  useRemotePositionStore,
  type Connection,
  usePreferencesStore,
} from '@patch/client';
import { useEffect, useRef, useState } from 'react';
import { openRef } from '../lib/open.js';
import { positionFromRef, refFromPosition } from '../lib/viewPosition.js';
import type { ViewPositionTarget } from '../lib/viewPosition.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';

/** Quiet period after the last move before a position is reported. */
export const VIEW_POSITION_DEBOUNCE_MS = 800;

const INPUT_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/** Whether the user is looking at this window right now. */
function inUse(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

function samePosition(a: ViewPositionTarget | null, b: ViewPositionTarget | null): boolean {
  return a !== null && b !== null && a.page === b.page && a.id === b.id && a.seq === b.seq;
}

export function ViewPositionSync({ ws }: { ws: Connection | null }): null {
  // Captures and detached tabs have an explicitly requested screen. They
  // must neither adopt the account's last page nor publish their own position.
  const [isolated] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('tabWindow') === '1' || params.has('capture');
  });
  // What the focused tab shows: the page the user is on.
  const shown = useLayoutStore((s) => focusedRef(s));
  const scroll = useViewPositionStore((s) => s.scroll);
  // Account-wide "Open where I left off on other devices". Until the preferences have
  // loaded the answer is unknown, so nothing is reported or adopted.
  const enabled = usePreferencesStore((s) => s.loaded && s.preferences.syncPosition) && !isolated;
  // The user has touched this surface since it launched / came to the front.
  const activeRef = useRef(false);
  // Still waiting for the launch snapshot.
  const launchRef = useRef(true);
  // The last position this surface sent, so the same place is never re-sent.
  const sentRef = useRef<ViewPositionTarget | null>(null);
  // Bumped on the first touch after launch / foreground so the page the user is
  // already on is reported without them having to navigate or scroll first.
  const [activations, setActivations] = useState(0);

  const current = (): ViewPositionTarget | null => {
    const ref = focusedRef(useLayoutStore.getState());
    if (!ref) return null;
    const sc = useViewPositionStore.getState().scroll;
    return positionFromRef(ref, ref.kind === 'chat' && sc?.chatId === ref.chatId ? sc.seq : null);
  };

  const report = (): void => {
    if (!ws || !activeRef.current) return;
    const prefs = usePreferencesStore.getState();
    if (isolated || !prefs.loaded || !prefs.preferences.syncPosition) return;
    const pos = current();
    if (!pos || samePosition(pos, sentRef.current)) return;
    sentRef.current = pos;
    ws.send({ type: 'view_position.set', ...pos });
  };
  const reportRef = useRef(report);
  reportRef.current = report;

  // Decide on the remote position as it arrives: go there while the user is
  // away from this window, drop it while they are using it.
  const settle = (launch: boolean): void => {
    if (isolated) return;
    const st = useViewPositionStore.getState();
    const own = usePresenceStore.getState().surfaceId;
    const r = useRemotePositionStore.getState().remote;
    const prefs = usePreferencesStore.getState();
    if (!prefs.loaded || !prefs.preferences.syncPosition) return;
    if (!r || r.updatedAt <= st.handledAt) return;
    // Own positions are echoes, except a fresh launch restoring where it closed.
    if (r.surfaceId === own && !launch) return;
    st.markHandled(r.updatedAt);
    if (!launch && inUse()) return;
    // What this window now shows was chosen elsewhere; it is not news to send back.
    sentRef.current = {
      page: r.page,
      ...(r.id !== undefined ? { id: r.id } : {}),
      ...(r.seq !== undefined ? { seq: r.seq } : {}),
    };
    openRef(refFromPosition(r), 'open', r.seq);
  };

  const settleRef = useRef(settle);
  settleRef.current = settle;
  // Decided the moment a position arrives — whether the user is looking at this
  // window is a fact about that moment, not about when React next renders.
  const onRemote = (): void => {
    const st = useViewPositionStore.getState();
    const r = useRemotePositionStore.getState().remote;
    const prefs = usePreferencesStore.getState();
    if (isolated || !r || !prefs.loaded || !prefs.preferences.syncPosition) return;
    if (launchRef.current) {
      launchRef.current = false;
      // The launch snapshot: open where the user was, unless they already chose a
      // destination here (touched the page, or opened it at an address).
      if (!activeRef.current && !st.launchTarget) settleRef.current(true);
      else st.markHandled(r.updatedAt);
      return;
    }
    settleRef.current(false);
  };
  const onRemoteRef = useRef(onRemote);
  onRemoteRef.current = onRemote;
  useEffect(
    () =>
      useRemotePositionStore.subscribe((s, prev) => {
        if (s.remote !== prev.remote) onRemoteRef.current();
      }),
    [],
  );
  // A snapshot that landed before the preferences loaded is decided once they have.
  useEffect(() => {
    if (enabled) onRemoteRef.current();
  }, [enabled]);

  useEffect(() => {
    const onInput = (): void => {
      if (!activeRef.current) setActivations((n) => n + 1);
      activeRef.current = true;
      launchRef.current = false;
    };
    // Leaving the window: send where the user stopped, once, then stop counting
    // as in use until they touch it again.
    const onLeave = (): void => {
      reportRef.current();
      activeRef.current = false;
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') onLeave();
    };
    for (const e of INPUT_EVENTS) window.addEventListener(e, onInput, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onLeave);
    return () => {
      for (const e of INPUT_EVENTS) window.removeEventListener(e, onInput);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onLeave);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setTimeout(() => reportRef.current(), VIEW_POSITION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [ws, enabled, shown, scroll, activations]);

  return null;
}
