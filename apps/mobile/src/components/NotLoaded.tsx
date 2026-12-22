import React from 'react';
import { Text, View } from 'react-native';
import { usePresenceStore, useLinkDown } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** What a screen says for something it has never loaded: it opens once the device is back online, or it is on its way. A refusal from the server is said in its place. */
export function NotLoaded({ error = null }: { error?: string | null }): React.ReactElement {
  const colors = useTheme();
  const down = useLinkDown();
  // Only a device with no internet is "offline"; a link that is down with internet is still being tried.
  const hasInternet = usePresenceStore((s) => s.hasInternet);
  return (
    <View testID="not-loaded" style={{ alignItems: 'center', padding: space.xl }}>
      <Text style={{ ...typography.body, color: error ? colors.red : colors.ink3 }}>
        {error ?? (down && !hasInternet ? "Opens when you're back online" : 'Loading…')}
      </Text>
    </View>
  );
}
