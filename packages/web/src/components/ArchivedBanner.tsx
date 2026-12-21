// Shown when the open chat is archived. An archived chat keeps its transcript and composer;
// sending does not un-archive it (spec/04 § Lifecycle), so this is the only way back.

import type { JSX } from 'react';
import type { ChatRow } from '@patch/client';
import { api } from '../api/rest.js';
import { useRowAction } from '../lib/useRowAction.js';
import { Banner } from './Banner.js';

export function ArchivedBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const unarchive = useRowAction('unarchive', () => api.archiveChat(row.chatId, false));
  if (row.status !== 'archived') return null;
  return (
    <Banner
      tone="muted"
      className="banner-chat"
      testId="archived-banner"
      actions={
        <button
          type="button"
          className="btn btn-sm"
          data-testid="unarchive-btn"
          onClick={unarchive}
        >
          Unarchive
        </button>
      }
    >
      Archived
    </Banner>
  );
}
