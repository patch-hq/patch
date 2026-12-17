// Amber WS banner at the top of the chat list. Shown for `reconnecting` /
// `offline` ONLY — never for the initial `connecting` state (NO offline flash
// on load) and never when connected — and only after the link has been down
// for the disconnect grace with the app in the foreground, so opening an idle
// app does not flash it. Per spec/15 § Offline / error states.

import React, { useEffect } from 'react';
import { migratingLine, migrationRetryMs } from '@patch/wire';
import { Pressable, Text, View } from 'react-native';
import { usePresenceStore } from '../stores/presenceStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';
import { probeMigration } from '../lib/migrationWatch';
import { useMigrationStore } from '../stores/migrationStore';
import { offlineBannerText } from '../lib/connection';
import { radii, space, typography, useTheme } from '../lib/theme';

/** The reconnecting banner's text, or null while the link is fine (also read by the chat's status lines). */
export function useOfflineBanner(): { label: string; restarting: boolean } | null {
  const conn = usePresenceStore((s) => s.connection);
  const outageVisible = usePresenceStore((s) => s.outageVisible);
  const serverLost = usePresenceStore((s) => s.serverLost);
  const restarting = usePresenceStore((s) => s.restarting);
  // "Update automatically" off: the restart is not into a new version, so say only Restarting.
  const autoUpdate = useSettingsStore((s) => s.data?.preferences.autoUpdateHosts !== false);
  const label = offlineBannerText(conn, outageVisible, serverLost, restarting, autoUpdate);
  return label === null ? null : { label, restarting: restarting !== null };
}

export function OfflineBanner(): React.ReactElement | null {
  const colors = useTheme();
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const banner = useOfflineBanner();
  const migrating = useMigrationStore((s) => s.status);
  const down = banner !== null;
  // A server that will not connect may be migrating its records: ask it, and keep asking at its pace.
  useEffect(() => {
    if (!down) {
      useMigrationStore.getState().set(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async (): Promise<void> => {
      const found = await probeMigration();
      if (stopped) return;
      useMigrationStore.getState().set(found?.status ?? null);
      if (found) timer = setTimeout(() => void run(), migrationRetryMs(found.retryAfter));
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [down]);
  if (banner === null) return null;
  const { label, restarting } = banner;
  if (migrating !== null) {
    return (
      <View
        testID="migration-banner"
        style={{
          backgroundColor: colors.waitingTint,
          borderColor: colors.waiting,
          borderWidth: 1,
          paddingHorizontal: space.md,
          paddingVertical: space.xs,
          borderRadius: radii.md,
          marginHorizontal: space.sm,
          marginTop: space.sm,
        }}
      >
        <Text style={{ color: colors.waiting, ...typography.meta }}>
          {migratingLine(migrating)}
        </Text>
      </View>
    );
  }
  return (
    <View
      testID="offline-banner"
      style={{
        backgroundColor: colors.waitingTint,
        borderColor: colors.waiting,
        borderWidth: 1,
        paddingHorizontal: space.md,
        paddingVertical: space.xs,
        borderRadius: radii.md,
        marginHorizontal: space.sm,
        marginTop: space.sm,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View
          testID="offline-dot"
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: colors.waiting,
            marginRight: space.sm,
          }}
        />
        <Text style={{ color: colors.waiting, ...typography.meta }}>{label}</Text>
      </View>
      {restarting ? null : (
        <>
          {/* spec/12 § Connection diagnostics screen: 'Reconnecting…' on its own is
          a dead end — the banner must open the diagnostics screen. */}
          <Pressable
            testID="offline-diagnose"
            accessibilityRole="button"
            accessibilityLabel="Diagnose the connection"
            onPress={() => setDiagnosticsOpen(true)}
          >
            <Text
              style={{ color: colors.waiting, ...typography.meta, textDecorationLine: 'underline' }}
            >
              Diagnose
            </Text>
          </Pressable>
        </>
      )}
    </View>
  );
}
