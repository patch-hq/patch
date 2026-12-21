// Amber WS banner at the top of the chat list. Shown for `reconnecting` /
// `offline` ONLY — never for the initial `connecting` state (NO offline flash
// on load) and never when connected — and only after the link has been down
// for the disconnect grace with the app in the foreground, so opening an idle
// app does not flash it. Per spec/15 § Offline / error states.

import React from 'react';
import { useOutageStore } from '../stores/outageStore';
import { useUiStore } from '../stores/uiStore';
import { usePresenceStore, usePreference } from '@patch/client';
import { offlineBannerText } from '../lib/connection';
import { Banner } from './ui/Banner';

/** The reconnecting banner's text, or null while the link is fine (also read by the chat's status lines). */
export function useOfflineBanner(): { label: string; restarting: boolean } | null {
  const conn = usePresenceStore((s) => s.connection);
  const outageVisible = useOutageStore((s) => s.outageVisible);
  const serverLost = useOutageStore((s) => s.serverLost);
  const restarting = usePresenceStore((s) => s.restarting);
  // "Update automatically" off: the restart is not into a new version, so say only Restarting.
  const autoUpdate = usePreference((p) => p.autoUpdateHosts !== false);
  const label = offlineBannerText(conn, outageVisible, serverLost, restarting, autoUpdate);
  return label === null ? null : { label, restarting: restarting !== null };
}

export function OfflineBanner(): React.ReactElement | null {
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const banner = useOfflineBanner();
  if (banner === null) return null;
  return (
    <Banner
      testID="offline-banner"
      tone="warn"
      dot
      lines={[banner.label]}
      // spec/12 § Connection diagnostics screen: 'Reconnecting…' on its own is a dead end.
      actions={
        banner.restarting
          ? []
          : [
              {
                label: 'Diagnose',
                testID: 'offline-diagnose',
                onPress: () => setDiagnosticsOpen(true),
              },
            ]
      }
    />
  );
}
