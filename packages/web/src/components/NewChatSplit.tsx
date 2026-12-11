// `+ New chat` and its caret as one segmented button (spec/14 § Sidebar §8,
// § New windows). The wide segment starts the chat in this window; the caret
// opens the window actions.

import type { JSX } from 'react';
import { ChevronDown, ExternalLink, PanelLeft } from 'lucide-react';
import { newChatPath } from '../lib/newChat.js';
import { openNewChatInNewWindow, openSidebarInNewWindow } from '../lib/newWindow.js';
import { openPath } from '../lib/open.js';
import { shortcutLabel, useActionGlyphs } from '../lib/shortcuts.js';
import { useAnchoredMenu } from '../lib/useAnchoredMenu.js';

export function NewChatSplit({ standalone }: { standalone: boolean }): JSX.Element {
  const newChatGlyphs = useActionGlyphs('newChat');
  const menu = useAnchoredMenu();
  const run = (action: () => void) => () => {
    menu.close();
    action();
  };
  return (
    <span className="new-chat-row" data-testid="new-chat-row">
      <button
        type="button"
        className="new-chat-fab"
        data-testid="new-chat-fab"
        title={shortcutLabel(newChatGlyphs)}
        onClick={() => openPath(newChatPath())}
      >
        + New chat
      </button>
      <button
        type="button"
        ref={menu.triggerRef}
        className="new-chat-split-toggle"
        data-testid="new-chat-split-toggle"
        aria-label="New chat options"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      >
        <ChevronDown size={16} aria-hidden />
      </button>
      {menu.open ? (
        <div
          ref={menu.menuRef}
          className="menu new-chat-split-menu"
          role="menu"
          data-testid="new-chat-split-menu"
        >
          <button
            type="button"
            role="menuitem"
            className="menu-item new-chat-split-item"
            data-testid="new-chat-in-new-window"
            onClick={run(openNewChatInNewWindow)}
          >
            <ExternalLink size={14} aria-hidden />
            New chat in new window
          </button>
          {standalone ? null : (
            <button
              type="button"
              role="menuitem"
              className="new-chat-split-item"
              data-testid="sidebar-open-window"
              onClick={run(openSidebarInNewWindow)}
            >
              <PanelLeft size={14} aria-hidden />
              Open sidebar in new window
            </button>
          )}
        </div>
      ) : null}
    </span>
  );
}
