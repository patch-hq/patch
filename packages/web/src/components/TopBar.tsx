// Back and forward, once, at the start of the top-left group's tab row; ⌘←/⌘→ are
// bound here and nowhere else. They drive the focused tab: a page with its own
// history (the browser) through its adapter, any other through the tab's history.
import { useEffect, useRef, type JSX } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { TAB_KINDS, type NavAdapter } from '../layout/tabKinds.js';
import { matchesAction } from '../lib/keymap.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { focusedTab } from '../model/select.js';
import { canBack, canForward, current } from '../model/tab.js';
import type { Tab } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';

/** Where ⌘← and ⌘→ already mean something: text fields, rich-text editors and the terminal. */
const TEXT_EDITING =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], .xterm';

function NavButtons(nav: NavAdapter): JSX.Element {
  const backGlyphs = useActionGlyphs('historyBack');
  const forwardGlyphs = useActionGlyphs('historyForward');
  const latest = useRef(nav);
  latest.current = nav;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const overrides = useUiStore.getState().shortcutOverrides;
      const back = matchesAction(e, 'historyBack', overrides);
      if (!back && !matchesAction(e, 'historyForward', overrides)) return;
      if ((e.target as HTMLElement | null)?.closest?.(TEXT_EDITING)) return;
      e.preventDefault();
      const { canBack: b, canForward: f, back: goBack, forward: goForward } = latest.current;
      if (back && b) goBack();
      else if (!back && f) goForward();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return (
    <div className="nav-history" data-testid="nav-history">
      <button
        type="button"
        className="nav-history-btn"
        data-testid="nav-back"
        aria-label="Back"
        title={shortcutTitle('Back', backGlyphs)}
        disabled={!nav.canBack}
        onClick={nav.back}
      >
        <ChevronLeft size={16} aria-hidden />
      </button>
      <button
        type="button"
        className="nav-history-btn"
        data-testid="nav-forward"
        aria-label="Forward"
        title={shortcutTitle('Forward', forwardGlyphs)}
        disabled={!nav.canForward}
        onClick={nav.forward}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  );
}

function HistoryNav({ tab }: { tab: Tab | undefined }): JSX.Element {
  const back = useLayoutStore((s) => s.back);
  const forward = useLayoutStore((s) => s.forward);
  return (
    <NavButtons
      canBack={!!tab && canBack(tab)}
      canForward={!!tab && canForward(tab)}
      back={back}
      forward={forward}
    />
  );
}

function AdapterNav({ tab, useNav }: { tab: Tab; useNav: (tab: Tab) => NavAdapter }): JSX.Element {
  return <NavButtons {...useNav(tab)} />;
}

export function TopBar(): JSX.Element {
  const tab = useLayoutStore((s) => focusedTab(s));
  const useNav = tab ? TAB_KINDS[current(tab).kind].useNav : undefined;
  return tab && useNav ? (
    <AdapterNav key={current(tab).kind} tab={tab} useNav={useNav as (t: Tab) => NavAdapter} />
  ) : (
    <HistoryNav tab={tab} />
  );
}
