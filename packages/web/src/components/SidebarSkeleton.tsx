// The sidebar's cold-start placeholder and its Manager row.
import type { JSX } from 'react';
import { Compass } from 'lucide-react';
import type { ChatRow } from '../stores/types.js';
import { ChatRowView } from './SidebarChatRow.js';

const SIDEBAR_SKELETON_WIDTHS = [62, 84, 48, 70, 56];

// The cold-start / post-deploy-reload placeholder for the pinned + folder
// rows below the fixed band — grey bars at row height, no copy, so the gap
// before `GET /api/chats` resolves reads as "arriving" rather than "you have
// no chats" (spec/14 § "loading is drawn, not implied").
export function SidebarSkeleton(): JSX.Element {
  return (
    <div className="browse-skeleton" data-testid="sidebar-skeleton">
      {SIDEBAR_SKELETON_WIDTHS.map((w, i) => (
        <span key={i} className="browse-skeleton-line" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

// The Manager row carries no explainer tooltip (spec/14 § Copy — no helper
// text): it has a visible label, and what Manager IS belongs in the thread, not
// in a two-sentence hover. Like every other row it falls back to its own full
// title as the tooltip, which is the one tooltip a clipped name must have.
export function ManagerRow({ row }: { row: ChatRow | null }): JSX.Element {
  if (!row) {
    return (
      <div className="sb-row special" data-testid="manager-row-empty" title="Manager">
        <Compass className="manager-glyph" data-testid="manager-glyph" size={16} aria-hidden />
        <span className="name">Manager</span>
      </div>
    );
  }
  return <ChatRowView row={row} special />;
}
