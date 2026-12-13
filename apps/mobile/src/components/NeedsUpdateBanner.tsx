// One notice for every update that has failed or got stuck (spec/15 § Update notice), on the
// Chats tab. With auto-update on a version gap shows nothing; the notice names each host and
// what failed. One button across all hosts. Not dismissible: it ends when the update does.

import React, { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { updateNotice } from '@patch/wire';
import { api } from '../api/rest';
import { usePresenceStore } from '../stores/presenceStore';
import { useSettingsStore } from '../stores/settingsStore';
import { sendToHost } from './settings/hostSend';
import { radii, space, typography, useTheme } from '../lib/theme';

export function NeedsUpdateBanner(): React.ReactElement | null {
  const colors = useTheme();
  const hosts = usePresenceStore((s) => s.hosts);
  const autoUpdate = useSettingsStore((s) => s.data?.preferences.autoUpdateHosts !== false);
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
    <View
      testID="needs-update"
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
      {notice.lines.map((line) => (
        <Text key={line} style={{ color: colors.leafSoft, ...typography.meta }}>
          {line}
        </Text>
      ))}
      <Pressable
        testID="needs-update-button"
        accessibilityRole="button"
        disabled={busy}
        onPress={press}
      >
        <Text style={{ color: colors.leafSoft, ...typography.meta }}>
          {busy ? 'Updating…' : 'Try again'}
        </Text>
      </Pressable>
    </View>
  );
}
