// The warning that the focused chat's host is running short of disk space,
// memory or CPU (spec/03 § Host health). The server decides what is short and
// sends it with the host's report; this only says it, in the words every
// surface shares.

import type { JSX } from 'react';
import { describeHostStrain } from '@patch/wire';
import { useChatStore, usePresenceStore } from '@patch/client';
import { Banner } from './Banner.js';

export function HostStrainBanner({ chatId }: { chatId: string | null }): JSX.Element | null {
  const hostId = useChatStore((s) => (chatId === null ? undefined : s.chats[chatId]?.hostId));
  const host = usePresenceStore((s) => (hostId === undefined ? undefined : s.hosts[hostId]?.host));
  const strain = host?.strain;
  if (host === undefined || host === null || strain === undefined || strain.length === 0)
    return null;
  const { text, critical } = describeHostStrain(host.hostName, strain);
  return (
    <Banner
      tone={critical ? 'danger' : 'warn'}
      className="banner-shell"
      testId="host-strain-banner"
      data-critical={String(critical)}
    >
      {text}
    </Banner>
  );
}
