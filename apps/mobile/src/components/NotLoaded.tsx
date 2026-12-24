import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { usePresenceStore, useLinkDown, type LoadView } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/**
 * What a screen says for something it has never loaded: it opens once the device is back online, it is on
 * its way, it is slow (`view` "slow"), or the server refused it. Slow and refused offer Retry (spec/12 § Loading).
 */
export function NotLoaded({
  error = null,
  view,
  onRetry,
}: {
  error?: string | null;
  view?: LoadView;
  onRetry?: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const down = useLinkDown();
  // Only a device with no internet is "offline"; a link that is down with internet is still being tried.
  const hasInternet = usePresenceStore((s) => s.hasInternet);
  const offline = down && !hasInternet;
  const slow = view === 'slow' && !offline;
  return (
    <View testID="not-loaded" style={{ alignItems: 'center', padding: space.xl, gap: space.md }}>
      <Text style={{ ...typography.body, color: error ? colors.red : colors.ink3 }}>
        {error ?? (offline ? "Opens when you're back online" : slow ? 'Still loading' : 'Loading…')}
      </Text>
      {onRetry && (slow || error) ? (
        <Pressable testID="not-loaded-retry" accessibilityRole="button" onPress={onRetry}>
          <Text style={{ ...typography.body, color: colors.ink, fontWeight: '600' }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
