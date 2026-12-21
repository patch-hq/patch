import React from 'react';
import { Text, View } from 'react-native';
import { useLinkDown } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** What a screen says for something it has never loaded: it opens once the link is back, or it is on its way. A refusal from the server is said in its place. */
export function NotLoaded({ error = null }: { error?: string | null }): React.ReactElement {
  const colors = useTheme();
  const down = useLinkDown();
  return (
    <View testID="not-loaded" style={{ alignItems: 'center', padding: space.xl }}>
      <Text style={{ ...typography.body, color: error ? colors.red : colors.ink3 }}>
        {error ?? (down ? "Opens when you're back online" : 'Loading…')}
      </Text>
    </View>
  );
}
