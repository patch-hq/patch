// One notice for every update that has failed or got stuck (spec/15 § Update notice), on the
// Chats tab. With auto-update on a version gap shows nothing; the notice names each host and
// what failed. One button across all hosts. Not dismissible: it ends when the update does.

import { useApplyHostUpdates, useHostUpdateNotice } from '@patch/client';
import React from 'react';
import type { UpdateNotice } from '@patch/wire';
import { api } from '../api/rest';
import { sendToHost } from './settings/hostSend';
import { Banner } from './ui/Banner';

export function NeedsUpdateBanner(): React.ReactElement | null {
  const notice = useHostUpdateNotice();
  return notice ? <Notice notice={notice} /> : null;
}

function Notice({ notice }: { notice: UpdateNotice }): React.ReactElement {
  const { apply, busy, failure } = useApplyHostUpdates(notice, {
    updateHost: (hostId) => void sendToHost(hostId, { type: 'host.update', hostId }, 'update'),
    updateAll: () => api.updateAll(),
  });
  return (
    <Banner
      testID="needs-update"
      tone="warn"
      dot
      lines={failure === null ? notice.lines : [...notice.lines, failure]}
      actions={[
        {
          label: busy ? 'Updating…' : 'Try again',
          testID: 'needs-update-button',
          disabled: busy,
          onPress: apply,
        },
      ]}
    />
  );
}
