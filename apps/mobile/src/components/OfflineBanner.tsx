// Amber WS banner at the top of the chat list. Shown for `reconnecting` /
// `offline` ONLY — never for the initial `connecting` state (NO offline flash
// on load) and never when connected — and only after the link has been down
// for the disconnect grace with the app in the foreground, so opening an idle
// app does not flash it. Per spec/15 § Offline / error states.

import React from 'react';
import { useUiStore } from '../stores/uiStore';
import { useConnectionBanner } from '@patch/client';
import { Banner } from './ui/Banner';

export function OfflineBanner(): React.ReactElement | null {
  const setDiagnosticsOpen = useUiStore((s) => s.setDiagnosticsOpen);
  const banner = useConnectionBanner();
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
