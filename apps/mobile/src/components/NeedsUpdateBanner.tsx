// One notice for every update that has failed or got stuck (spec/15 § Update notice), on the
// Chats tab. With auto-update on a version gap shows nothing; the notice names each host and
// what failed. One button across all hosts. Not dismissible: it ends when the update does.

import { usePresenceStore, usePreference } from '@patch/client';
import React, { useState } from 'react';
import { Alert } from 'react-native';
import { updateNotice } from '@patch/wire';
import { api } from '../api/rest';
import { sendToHost } from './settings/hostSend';
import { Banner } from './ui/Banner';

export function NeedsUpdateBanner(): React.ReactElement | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const autoUpdate = usePreference((p) => p.autoUpdateHosts !== false);
  const [busy, setBusy] = useState(false);
  const notice = updateNotice(
    Object.values(hosts).flatMap((h) => (h.host ? [{ hostId: h.hostId, report: h.host }] : [])),
    autoUpdate,
  );
  if (!notice) return null;
  const press = (): void => {
    for (const hostId of notice.hostIds) {
      sendToHost(hostId, { type: 'host.update', hostId }, 'Update');
    }
    if (notice.updateServer) {
      setBusy(true);
      api.updateAll().catch((e: Error) => {
        setBusy(false);
        Alert.alert('Update failed', e.message);
      });
    }
  };
  return (
    <Banner
      testID="needs-update"
      tone="accent"
      lines={notice.lines}
      action={{
        label: busy ? 'Updating…' : 'Try again',
        testID: 'needs-update-button',
        disabled: busy,
        onPress: press,
      }}
    />
  );
}
