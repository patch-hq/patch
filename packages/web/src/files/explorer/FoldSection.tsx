import { ChevronDown, ChevronRight } from 'lucide-react';
import type { JSX, ReactNode } from 'react';
import { useFilesUiStore } from '../filesUiStore.js';

/** A titled part of the Files sidebar that its heading folds away. */
export function FoldSection({
  title,
  section,
  testId,
  children,
}: {
  title: string;
  section: 'favouritesOpen' | 'recentEditsOpen';
  testId: string;
  children: ReactNode;
}): JSX.Element {
  const open = useFilesUiStore((s) => s[section]);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="fx-fold" data-testid={testId}>
      <div className="folder-head">
        <button
          type="button"
          className="folder-head-toggle"
          data-testid={`${testId}-toggle`}
          aria-expanded={open}
          onClick={() => useFilesUiStore.getState().toggleSection(section)}
        >
          <Chevron size={13} aria-hidden className="folder-head-chev" />
          <span className="folder-head-label">{title}</span>
        </button>
      </div>
      {open ? children : null}
    </section>
  );
}
