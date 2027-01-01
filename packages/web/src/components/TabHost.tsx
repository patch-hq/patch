// Tab content is mounted once per tab, into a detached host element the tab owns;
// a group's content slot only adopts that element. Moving a tab to another group or
// splitting the group therefore moves a DOM node instead of remounting its content, so
// a chat, terminal or editor keeps its state. Mounted are the tabs on screen, and out of sight
// the last used of a kind that is kept (model/types.ts), its page still loaded.
import {
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useRef,
  type JSX,
} from 'react';
import { createPortal } from 'react-dom';
import { lastUsed, type Connection } from '@patch/client';
import { TAB_KINDS, type KindBehaviour } from '../layout/tabKinds.js';
import { shownTabs } from '../model/splits.js';
import { refKey } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import { isKept, type Ref, type Tab } from '../model/types.js';
import { moveInto, park } from '../lib/moveElement.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { AppErrorBoundary } from './AppErrorBoundary.js';

/** Tabs of a kept kind whose page stays loaded, those on screen included. */
const KEPT_TABS = 8;

const hosts = new Map<string, HTMLElement>();
const mounted = new Set<string>();

function hostOf(tabId: string): HTMLElement {
  let el = hosts.get(tabId);
  if (!el) {
    el = document.createElement('div');
    el.className = 'tab-host';
    el.style.display = 'contents';
    hosts.set(tabId, el);
  }
  return el;
}

const HostedTab = memo(function HostedTab({
  tab,
  focused,
  ws,
}: {
  tab: Tab;
  focused: boolean;
  ws: Connection | null;
}): JSX.Element {
  const el = hostOf(tab.id);
  useLayoutEffect(() => {
    mounted.add(tab.id);
    return () => {
      mounted.delete(tab.id);
      // Deferred so StrictMode's simulated unmount/remount doesn't tear down a host still in use.
      queueMicrotask(() => {
        if (mounted.has(tab.id)) return;
        hosts.get(tab.id)?.remove();
        hosts.delete(tab.id);
      });
    };
  }, [tab.id]);
  // Deferred, so a page whose code is still loading leaves the old one on screen instead of a blank.
  // The tab is deferred whole: a page must never see its ref with another page's jump target.
  const shown = useDeferredValue(tab);
  const ref = shown.ref;
  const clearSeq = useCallback(() => useLayoutStore.getState().clearSeq(tab.id), [tab.id]);
  const { Content } = TAB_KINDS[ref.kind] as KindBehaviour<Ref>;
  return createPortal(
    <AppErrorBoundary resetKey={refKey(ref)}>
      <Suspense fallback={null}>
        <Content
          key={`${tab.id}:${pageInstanceKey(ref)}`}
          ref={ref}
          tab={shown}
          focused={focused}
          ws={ws}
          clearSeq={clearSeq}
        />
      </Suspense>
    </AppErrorBoundary>,
    el,
  );
});

/**
 * What makes a tab a NEW page instance, so its state is thrown away. A ref's identity, except that a new
 * chat's draft is not: the screen pins the draft it resolved into its own ref and adopts a draft the
 * sidebar switches to, in place. Keyed by the draft it would remount just after first paint, and lose
 * whatever was done in that moment.
 */
function pageInstanceKey(ref: Ref): string {
  return ref.kind === 'newChat' ? JSON.stringify(['newChat']) : refKey(ref);
}

/** Every tab on screen or kept, mounted. One flat list keyed by tab, so a move never remounts. */
export function TabHosts({ ws }: { ws: Connection | null }): JSX.Element {
  const root = useLayoutStore((s) => s.root);
  const workspaces = useLayoutStore((s) => s.workspaces);
  const focusedGroupId = useLayoutStore((s) => s.focusedGroupId);
  const used = useRef<string[]>([]);
  const shown = groupsOf(root).flatMap((g) => {
    const workspace = workspaces[g.workspaceId]!;
    return shownTabs(workspace).map((tab) => ({
      tab,
      focused: g.id === focusedGroupId && tab.id === workspace.activeId,
    }));
  });
  const onScreen = new Set(shown.map(({ tab }) => tab.id));
  const keepable = new Map(
    Object.values(workspaces).flatMap((w) =>
      w.tabs.filter((t) => isKept(t.ref)).map((t) => [t.id, t] as const),
    ),
  );
  const alive = (id: string): boolean => keepable.has(id);
  used.current = lastUsed([...onScreen].filter(alive), used.current.filter(alive), KEPT_TABS);
  const kept = used.current
    .filter((id) => !onScreen.has(id))
    .map((id) => ({ tab: keepable.get(id)!, focused: false }));
  return (
    <>
      {[...shown, ...kept].map(({ tab, focused }) => (
        <HostedTab key={tab.id} tab={tab} focused={focused} ws={ws} />
      ))}
    </>
  );
}

/** Where a pane shows its tab: adopts the tab's host element. */
export function TabSlot({ tabId }: { tabId: string }): JSX.Element {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = slot.current;
    const host = hostOf(tabId);
    // Moving an element out of the document drops focus inside it: never re-append one
    // that is already here, and give the cursor back when it really moves.
    if (!el) return;
    const focused = document.activeElement;
    if (host.parentElement !== el) moveInto(el, host);
    if (
      focused instanceof HTMLElement &&
      focused !== document.activeElement &&
      host.contains(focused)
    ) {
      focused.focus({ preventScroll: true });
    }
    return () => {
      if (host.parentElement === el) park(host);
    };
  }, [tabId]);
  return <div ref={slot} className="tab-slot" style={{ display: 'contents' }} />;
}
