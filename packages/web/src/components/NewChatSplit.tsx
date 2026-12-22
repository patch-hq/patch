// `+ New chat` and its caret as one segmented button (spec/14 § Sidebar §8,
// § New windows). The wide segment starts the chat in this window; the caret
// opens the window actions.

import type { JSX } from 'react';
import { ChevronDown, ExternalLink, PanelLeft } from 'lucide-react';
import { newChatPath } from '../lib/newChat.js';
import { openNewChatInNewWindow, openSidebarInNewWindow } from '../lib/newWindow.js';
import { openPath } from '../lib/open.js';
import { shortcutLabel, useActionGlyphs } from '../lib/shortcuts.js';
import { MenuButton } from './MenuButton.js';

export function NewChatSplit({ standalone }: { standalone: boolean }): JSX.Element {
  const newChatGlyphs = useActionGlyphs('newChat');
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
      <MenuButton
        className="new-chat-split"
        triggerProps={{
          className: 'new-chat-split-toggle',
          'data-testid': 'new-chat-split-toggle',
          'aria-label': 'New chat options',
        }}
        popup="menu"
        align="end"
        popupClassName="new-chat-split-menu"
        popupTestId="new-chat-split-menu"
        trigger={<ChevronDown size={16} aria-hidden />}
      >
        {(close) => (
          <>
            <button
              type="button"
              role="menuitem"
              className="menu-item new-chat-split-item"
              data-testid="new-chat-in-new-window"
              onClick={() => {
                close();
                openNewChatInNewWindow();
              }}
            >
              <ExternalLink size={14} aria-hidden />
              New chat in new window
            </button>
            {standalone ? null : (
              <button
                type="button"
                role="menuitem"
                className="menu-item new-chat-split-item"
                data-testid="sidebar-open-window"
                onClick={() => {
                  close();
                  openSidebarInNewWindow();
                }}
              >
                <PanelLeft size={14} aria-hidden />
                Open sidebar in new window
              </button>
            )}
          </>
        )}
      </MenuButton>
    </span>
  );
}
