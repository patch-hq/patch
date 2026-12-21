// The sidebar's bottom row of cold-storage icons (spec/14 § Sidebar §6): Hidden,
// Archived, Snoozed, Deleted and Automations, each opening its view in the main
// panel (spec/14 § Lifecycle views). An icon-only button carries its label and
// count as its tooltip (spec/14 § Copy). A count not known yet draws no number,
// never a 0, which would read as an empty section.
import type { JSX } from 'react';
import { useSidebarStore } from '../stores/sidebarStore.js';
import { Archive, Clock, EyeOff, Zap } from 'lucide-react';
import { SECTION_VIEWS, VIEW_KINDS, type ViewKind } from '@patch/wire';
import { hrefOf } from '../layout/url.js';
import { toggleRef } from '../lib/open.js';
import { useOpenable } from '../lib/useOpenable.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { DeleteIcon } from './icons.js';

const ICONS: Record<ViewKind, JSX.Element> = {
  hidden: <EyeOff size={18} aria-hidden className="arch-icon" />,
  archived: <Archive size={18} aria-hidden className="arch-icon" />,
  snoozed: <Clock size={18} aria-hidden className="arch-icon" />,
  deleted: <DeleteIcon size={18} className="arch-icon" />,
  automations: <Zap size={18} aria-hidden className="arch-icon" />,
};

function LifecycleIcon({ kind, count }: { kind: ViewKind; count: number | null }): JSX.Element {
  const ref = { kind: 'lifecycle', section: kind } as const;
  const open = useOpenable(ref);
  const active = useLayoutStore((s) => {
    const ref = focusedRef(s);
    return ref?.kind === 'lifecycle' && ref.section === kind;
  });
  const chord = useActionGlyphs('toggleArchived');
  const title = SECTION_VIEWS[kind].title;
  const withCount = count === null ? title : `${title} · ${count}`;
  return (
    <>
      <a
        href={hrefOf(ref)}
        className={`arch-toggle${active ? ' active' : ''}`}
        data-testid={`${kind}-toggle`}
        title={kind === 'archived' && chord ? shortcutTitle(withCount, chord) : withCount}
        aria-label={title}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return open.onClick(e);
          e.preventDefault();
          toggleRef(ref, 'open');
        }}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        {ICONS[kind]}
      </a>
      {open.menu}
    </>
  );
}

export function SidebarLifecycleIcons(): JSX.Element | null {
  const counts = useSidebarStore((s) => s.sectionCounts);
  // An icon is drawn once its section has something in it: five icons for five
  // empty sections tell a newcomer nothing. Snoozed is always drawn.
  const shown = VIEW_KINDS.filter((k) => k === 'snoozed' || counts === null || counts[k] > 0);
  if (shown.length === 0) return null;
  return (
    <div className="sb-lifecycle" data-testid="sb-lifecycle">
      <div className="sb-lifecycle-icons" data-testid="sb-lifecycle-icons">
        {shown.map((k) => (
          <LifecycleIcon key={k} kind={k} count={counts === null ? null : counts[k]} />
        ))}
      </div>
    </div>
  );
}
