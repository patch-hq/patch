// "A new build needs installing" (spec/11 § Mobile updates). Only for a build no
// update check can deliver — one on another native runtime — and it installs in
// place: tap, it downloads, Android's installer opens.

import React, { useEffect } from 'react';
import { Pressable, Text } from 'react-native';
import { appName } from '../lib/appVariant';
import { installApk, useApkInstallStore } from '../lib/apkInstall';
import { logPromptChange } from '../lib/updaterLog';
import { usePublishedApkStore } from '../lib/publishedApk';
import { usePresenceStore } from '../stores/presenceStore';
import { radii, space, typography, useTheme } from '../lib/theme';

export function AppUpdateBanner(): React.ReactElement | null {
  const colors = useTheme();
  const apk = usePublishedApkStore((s) => s.apk);
  const install = useApkInstallStore((s) => s.state);
  const updateNeeded = usePresenceStore((s) => s.updateNeeded);
  const needsInstall = !!apk?.needsInstall || (updateNeeded !== null && !!apk);
  const busy = install.phase === 'downloading' || install.phase === 'installing';
  const text = !apk
    ? null
    : install.phase === 'downloading'
      ? `Downloading ${appName()} ${apk.version}${install.fraction !== null ? ` · ${Math.round(install.fraction * 100)}%` : ''}`
      : install.phase === 'installing'
        ? `Installing ${appName()} ${apk.version}`
        : updateNeeded !== null
          ? 'Update needed'
          : `Install ${appName()} ${apk.version}`;
  // The log records the wording, not every download-percent tick.
  const shown = needsInstall && text !== null ? text.replace(/ · \d+%$/, '') : null;
  useEffect(() => logPromptChange('apk', shown), [shown]);
  if (!apk || !needsInstall || text === null) return null;
  return (
    <Pressable
      testID="app-update-banner"
      onPress={() => void installApk(apk.url, apk.version)}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={text}
      style={{
        backgroundColor: colors.accentTint,
        borderColor: colors.leaf,
        borderWidth: 1,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderRadius: radii.md,
        margin: space.sm,
      }}
    >
      <Text style={{ color: colors.leafSoft, ...typography.meta }}>{text}</Text>
    </Pressable>
  );
}
