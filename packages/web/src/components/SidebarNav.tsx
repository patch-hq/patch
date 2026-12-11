// The sidebar's page links: Files, Triage, Inbox, Pads, Jobs, Settings. Shared by
// the regular and batch sidebar bodies. The page in the focused tab gets the
// `active` class with the accent-tint background (spec/14 § Sidebar §7).
import type { JSX, MouseEvent as ReactMouseEvent } from 'react';
import { hrefOf } from '../layout/url.js';
import { SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../lib/responsiveShell.js';
import { useOpenable } from '../lib/useOpenable.js';
import { focusedRef } from '../model/select.js';
import type { Kind, Ref } from '../model/types.js';
import { useExperimental } from '../stores/preferencesStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';

function NavRow({
  to,
  also = [],
  testId,
  children,
}: {
  to: Ref;
  /** Other kinds that belong to the same section (a Pad's page lights Pads). */
  also?: Kind[];
  testId: string;
  children: string;
}): JSX.Element {
  const open = useOpenable(to);
  const active = useLayoutStore((s) => {
    const kind = focusedRef(s)?.kind;
    return kind !== undefined && (kind === to.kind || also.includes(kind));
  });
  return (
    <>
      <a
        href={hrefOf(to)}
        className={`nav-row ${active ? 'active' : ''}`}
        data-testid={testId}
        onClick={open.onClick}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        {children}
      </a>
      {open.menu}
    </>
  );
}

export function SidebarNav(): JSX.Element {
  const filesNav = useExperimental('experimentalFiles');
  const inboxOn = useExperimental('experimentalInbox');
  const waitingOn = useExperimental('experimentalWaiting');
  const triageOn = useExperimental('experimentalTriage');
  // Below the breakpoint the sidebar is a drawer over the page: picking a page
  // from here must dismiss it or the page opens hidden behind it. Modified
  // clicks open a new window and leave this one as it was; the standalone
  // sidebar window has nothing to collapse.
  const closeDrawerAfterPick = (e: ReactMouseEvent<HTMLElement>): void => {
    if (e.metaKey || e.ctrlKey) return;
    if (window.innerWidth >= SIDEBAR_AUTO_COLLAPSE_WIDTH) return;
    const row = (e.target as HTMLElement).closest('.nav-row');
    if (row === null) return;
    if (row.closest('.sidebar-window') !== null) return;
    useUiStore.getState().setSidebarCollapsed(true);
  };
  return (
    <nav className="sb-bottom" data-testid="bottom-nav" onClick={closeDrawerAfterPick}>
      <div className="nav-tabs" data-testid="nav-tabs">
        {filesNav && (
          <NavRow to={{ kind: 'hostFiles' }} testId="nav-files">
            Files
          </NavRow>
        )}
        {triageOn && (
          <NavRow to={{ kind: 'triage' }} testId="nav-triage">
            Triage
          </NavRow>
        )}
        {inboxOn && (
          <NavRow to={{ kind: 'inbox' }} testId="nav-inbox">
            Inbox
          </NavRow>
        )}
        {waitingOn && (
          <NavRow to={{ kind: 'waiting' }} testId="nav-waiting">
            Waiting
          </NavRow>
        )}
        <NavRow to={{ kind: 'pads' }} also={['pad', 'newPad']} testId="nav-pads">
          Pads
        </NavRow>
        <NavRow to={{ kind: 'jobs' }} also={['job']} testId="nav-jobs">
          Jobs
        </NavRow>
        <NavRow to={{ kind: 'settings' }} testId="nav-settings">
          Settings
        </NavRow>
      </div>
    </nav>
  );
}
