// The sidebar's page links: one row of icon-over-label buttons, Settings as an
// icon at the far right. Shared by the regular and batch sidebar bodies. The page
// in the focused tab gets the `active` class with the accent-tint background
// (spec/14 § Sidebar §7). Icons are the ones the page's tab wears.
import { useLayoutEffect, useRef, type JSX, type MouseEvent as ReactMouseEvent } from 'react';
import { hrefOf } from '../layout/url.js';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../lib/responsiveShell.js';
import { useOpenable } from '../lib/useOpenable.js';
import { focusedRef } from '../model/select.js';
import type { Kind, Ref } from '../model/types.js';
import {
  useExperimental,
  useExperimentalInbox,
  useExperimentalTriage,
} from '../stores/preferencesStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';

function NavRow({
  to,
  also = [],
  testId,
  label,
  iconOnly = false,
}: {
  to: Ref;
  /** Other kinds that belong to the same section (a Pad's page lights Pads). */
  also?: Kind[];
  testId: string;
  label: string;
  iconOnly?: boolean;
}): JSX.Element {
  const open = useOpenable(to);
  const active = useLayoutStore((s) => {
    const kind = focusedRef(s)?.kind;
    return kind !== undefined && (kind === to.kind || also.includes(kind));
  });
  const Icon = TAB_KINDS[to.kind].icon;
  return (
    <>
      <a
        href={hrefOf(to)}
        className={`nav-row${active ? ' active' : ''}${iconOnly ? ' nav-gear' : ''}`}
        data-testid={testId}
        title={label}
        aria-label={label}
        onClick={open.onClick}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        <Icon size={18} aria-hidden />
        {iconOnly ? null : <span>{label}</span>}
      </a>
      {open.menu}
    </>
  );
}

export function SidebarNav(): JSX.Element {
  const filesNav = useExperimental('experimentalFiles');
  const inboxOn = useExperimentalInbox();
  const triageOn = useExperimentalTriage();
  // Below the breakpoint the sidebar is a drawer over the page: picking a page
  // from here must dismiss it or the page opens hidden behind it. Modified
  // clicks open a new window and leave this one as it was; the standalone
  // sidebar window has nothing to collapse.
  // Labels show in full or not at all: with them drawn, a row that overflows its
  // box is switched to icons only (the names stay as tooltips). Measured, so it
  // follows the sidebar's width and how many links the flags allow.
  const tabsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = tabsRef.current;
    if (el === null) return;
    const fit = (): void => {
      el.classList.remove('compact');
      el.classList.toggle('compact', el.scrollWidth > el.clientWidth);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [filesNav, inboxOn, triageOn]);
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
      <div className="nav-tabs" data-testid="nav-tabs" ref={tabsRef}>
        <NavRow to={{ kind: 'waiting' }} testId="nav-waiting" label="Waiting" />
        <NavRow to={{ kind: 'pads' }} also={['pad', 'newPad']} testId="nav-pads" label="Pads" />
        <NavRow to={{ kind: 'jobs' }} also={['job']} testId="nav-jobs" label="Jobs" />
        {filesNav && <NavRow to={{ kind: 'hostFiles' }} testId="nav-files" label="Files" />}
        {triageOn && <NavRow to={{ kind: 'triage' }} testId="nav-triage" label="Triage" />}
        {inboxOn && <NavRow to={{ kind: 'inbox' }} testId="nav-inbox" label="Inbox" />}
        <NavRow to={{ kind: 'settings' }} testId="nav-settings" label="Settings" iconOnly />
      </div>
    </nav>
  );
}
