// Shown when the open chat is hidden from the sidebar, with the way to show it again.

import type { JSX } from 'react';
import { type ChatRow, isHidden } from '@patch/client';
import { api } from '../api/rest.js';
import { useRowAction } from '../lib/useRowAction.js';
import { Banner } from './Banner.js';

export function HiddenBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const show = useRowAction('show', () => api.hideChat(row.chatId, false));
  if (!isHidden(row)) return null;
  return (
    <Banner
      tone="muted"
      className="banner-chat"
      testId="hidden-banner"
      actions={
        <button type="button" className="btn btn-sm" data-testid="show-banner-btn" onClick={show}>
          Unhide
        </button>
      }
    >
      Hidden
    </Banner>
  );
}
