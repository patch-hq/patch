// Back and Forward through the app-wide history of selections. Rendered in the
// sidebar's brand row, or in the pane area's top-left slot when no full sidebar shows.
import type { JSX } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { canGo } from '../model/history.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { useLayoutStore } from '../stores/layoutStore.js';

export function NavButtons(): JSX.Element {
  const backGlyphs = useActionGlyphs('historyBack');
  const forwardGlyphs = useActionGlyphs('historyForward');
  const canBack = useLayoutStore((s) => canGo(s.history, -1));
  const canForward = useLayoutStore((s) => canGo(s.history, 1));
  const go = useLayoutStore((s) => s.go);
  return (
    <div className="nav-history" data-testid="nav-history">
      <button
        type="button"
        className="nav-history-btn"
        data-testid="nav-back"
        aria-label="Back"
        title={shortcutTitle('Back', backGlyphs)}
        disabled={!canBack}
        onClick={() => go(-1)}
      >
        <ChevronLeft size={16} aria-hidden />
      </button>
      <button
        type="button"
        className="nav-history-btn"
        data-testid="nav-forward"
        aria-label="Forward"
        title={shortcutTitle('Forward', forwardGlyphs)}
        disabled={!canForward}
        onClick={() => go(1)}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  );
}
