// A host that needs an update it has not made (spec/15 § Needs-update banner): one message
// and one button per host from `hostNotice`, on the Chats tab. Nothing while every host is
// fine. Not dismissible: the notice ends when the update does.

import React, { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { hostNotice } from '@patch/wire';
import { api } from '../api/rest';
import { usePresenceStore, type HostPresence } from '../stores/presenceStore';
import { sendToHost } from './settings/hostSend';
import { radii, space, typography, useTheme } from '../lib/theme';

type Notice = NonNullable<ReturnType<typeof hostNotice>>;

function NeedsUpdateRow({
  host,
  notice,
}: {
  host: HostPresence;
  notice: Notice;
}): React.ReactElement {
  const colors = useTheme();
  const [busy, setBusy] = useState(false);
  const press = (): void => {
    if (notice.remedy === 'update_host') {
      setBusy(sendToHost(host.hostId, { type: 'host.update', hostId: host.hostId }, 'Update'));
      return;
    }
    setBusy(true);
    api.updateAll().catch((e: Error) => {
      setBusy(false);
      Alert.alert('Update failed', e.message);
    });
  };
  return (
    <View
      testID={`needs-update-${host.hostId}`}
      accessibilityRole="alert"
      style={{
        backgroundColor: colors.accentTint,
        borderColor: colors.leaf,
        borderWidth: 1,
        padding: space.sm,
        borderRadius: radii.md,
        margin: space.sm,
        gap: space.sm,
      }}
    >
      <Text style={{ color: colors.leafSoft, ...typography.meta }}>{notice.text}</Text>
      <Pressable
        testID={`needs-update-${host.hostId}-button`}
        accessibilityRole="button"
        disabled={busy}
        onPress={press}
      >
        <Text style={{ color: colors.leafSoft, ...typography.meta }}>
          {busy ? 'Updating…' : notice.retry ? 'Try again' : 'Update now'}
        </Text>
      </Pressable>
    </View>
  );
}

export function NeedsUpdateBanner(): React.ReactElement | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const rows = Object.values(hosts).flatMap((host) => {
    const notice = host.host && hostNotice(host.host);
    return notice ? [{ host, notice }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map(({ host, notice }) => (
        <NeedsUpdateRow key={host.hostId} host={host} notice={notice} />
      ))}
    </>
  );
}
