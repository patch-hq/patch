// App-level daemon-offline banner. A first-class, self-explaining state — not
// silent degradation (spec/12 § Daemon-offline UX; spec/15 § Offline / error
// states). Distinct from the WS `reconnecting` banner: the server can be
// reachable while the host is down. Taps through to Settings → Hosts.

import React, { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { describeHostOffline } from '@patch/wire';
import { usePresenceStore } from '../stores/presenceStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';
import { hostOfflineBannerText } from '../lib/connection';
import { radii, space, textMin, typography, useTheme } from '../lib/theme';

/** The host-offline text (and why, and whether the host is just updating), or null while hosts are up. */
export function useHostOfflineBanner(): { text: string; why: string; updating: boolean } | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  const daemon = usePresenceStore((s) => s.daemon);
  // Why each host dropped off, where the server could tell from its last heartbeat.
  const why = usePresenceStore((s) =>
    Object.values(s.hosts)
      .filter((h) => !h.online && h.offlineReason)
      .map((h) =>
        describeHostOffline(
          (h.host?.hostName ?? h.hostId).trim(),
          h.offlineReason ?? undefined,
          h.offlineAt == null ? undefined : now - h.offlineAt,
        ),
      )
      .join('. '),
  );
  const autoUpdate = useSettingsStore((st) => st.data?.preferences.autoUpdateHosts !== false);
  // Every host that is down is mid-update (the server restarted into a new build): not an outage.
  const updating = usePresenceStore((st) => {
    const down = Object.values(st.hosts).filter((h) => !h.online);
    return autoUpdate && down.length > 0 && down.every((h) => h.hostId in st.hostsUpdating);
  });
  const text =
    updating && daemon === 'offline' ? 'Host is being updated' : hostOfflineBannerText(daemon);
  return text === null ? null : { text, why, updating };
}

export function HostOfflineBanner(): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const banner = useHostOfflineBanner();
  if (banner === null) return null;
  const { text, why, updating } = banner;
  return (
    <Pressable
      testID="daemon-offline-banner"
      onPress={() => router.push('/(tabs)/settings')}
      accessibilityRole="button"
      accessibilityLabel="Host offline — open Settings to see the host status"
      style={{
        backgroundColor: colors.waitingTint,
        borderColor: colors.waiting,
        borderWidth: 1,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderRadius: radii.md,
        marginHorizontal: space.lg,
        marginVertical: space.sm,
      }}
    >
      <Text style={{ color: colors.waiting, ...typography.meta }}>{text}</Text>
      {updating ? null : why !== '' ? (
        <Text style={{ color: colors.waiting, fontSize: textMin, marginTop: space.xs }}>
          {why}.
        </Text>
      ) : null}
      {updating ? null : (
        <>
          {/* Diagnose, not a dead end: opens the diagnostics screen as a dismissible
          overlay (spec/12 § Connection diagnostics screen). The app stays
          navigable — a daemon-offline surface is never blocked. */}
          <Pressable
            testID="daemon-offline-diagnose"
            accessibilityRole="button"
            accessibilityLabel="Diagnose the connection"
            onPress={() => setDiagnosticsOpen(true)}
          >
            <Text
              style={{
                color: colors.waiting,
                fontSize: textMin,
                marginTop: space.xs,
                textDecorationLine: 'underline',
              }}
            >
              Diagnose
            </Text>
          </Pressable>
        </>
      )}
    </Pressable>
  );
}
