// A host the server cannot work with as it is (spec/15 § Needs-update banner): the server's
// verdict as one message and one button, on the Chats tab. Nothing while every host is
// compatible. Not dismissible: the verdict ends when the update does.

import React, { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { describeCompat, type CompatVerdict } from '@patch/wire';
import { api } from '../api/rest';
import { hostNameOf, usePresenceStore, type HostPresence } from '../stores/presenceStore';
import { sendToHost } from './settings/hostSend';
import { radii, space, typography, useTheme } from '../lib/theme';

type NeedsUpdate = Exclude<CompatVerdict, { state: 'compatible' }>;

function NeedsUpdateRow({
  host,
  verdict,
}: {
  host: HostPresence;
  verdict: NeedsUpdate;
}): React.ReactElement {
  const colors = useTheme();
  const [busy, setBusy] = useState(false);
  const text = describeCompat(hostNameOf(host, host.hostId), verdict);
  const press = (): void => {
    if (verdict.remedy === 'update_host') {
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
      <Text style={{ color: colors.leafSoft, ...typography.meta }}>{text}</Text>
      <Pressable
        testID={`needs-update-${host.hostId}-button`}
        accessibilityRole="button"
        disabled={busy}
        onPress={press}
      >
        <Text style={{ color: colors.leafSoft, ...typography.meta }}>
          {busy ? 'Updating…' : 'Update now'}
        </Text>
      </Pressable>
    </View>
  );
}

export function NeedsUpdateBanner(): React.ReactElement | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const rows = Object.values(hosts).flatMap((host) => {
    const verdict = host.host?.compat;
    return verdict && verdict.state !== 'compatible' ? [{ host, verdict }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map(({ host, verdict }) => (
        <NeedsUpdateRow key={host.hostId} host={host} verdict={verdict} />
      ))}
    </>
  );
}
