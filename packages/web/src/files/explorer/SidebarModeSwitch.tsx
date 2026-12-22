import { Folder, MessageSquare } from 'lucide-react';
import type { JSX } from 'react';
import { useFilesUiStore, type SidebarMode } from '../filesUiStore.js';

const MODES: { mode: SidebarMode; label: string; Icon: typeof Folder }[] = [
  { mode: 'chats', label: 'Chats', Icon: MessageSquare },
  { mode: 'files', label: 'Files', Icon: Folder },
];

/** Chats / Files, at the top of the sidebar; ⌘E toggles. */
export function SidebarModeSwitch(): JSX.Element {
  const current = useFilesUiStore((s) => s.mode);
  return (
    <div className="fx-mode" role="radiogroup" aria-label="Sidebar" data-testid="sidebar-mode">
      {MODES.map(({ mode, label, Icon }) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={current === mode}
          className={current === mode ? 'on' : ''}
          data-testid={`sidebar-mode-${mode}`}
          onClick={() => useFilesUiStore.getState().setMode(mode)}
        >
          <Icon size={14} aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}
