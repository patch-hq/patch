import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { waitWords, type LoadView } from '@patch/client';
import { resolveTheme, space, typography, useTheme } from '../lib/theme';

/**
 * What a screen says for something it has never loaded, from the `view` `loadView` gave it: waiting for the link
 * (it opens by itself, so no Retry), on its way, slow, or refused. Slow and refused offer Retry (spec/12 § Loading).
 */
export function NotLoaded({
  error = null,
  view,
  away = null,
  onShade = false,
  onRetry,
}: {
  error?: string | null;
  view?: LoadView;
  /** A Files host that is away, in words (`useHostAway`): said in place of loading and of the refusal it caused. */
  away?: string | null;
  /** It sits on a dark ground, whatever the scheme. */
  onShade?: boolean;
  onRetry?: () => void;
}): React.ReactElement {
  const theme = useTheme();
  const colors = onShade ? resolveTheme('dark') : theme;
  const said = view === 'waiting' ? null : away;
  const slow = view === 'slow';
  return (
    <View testID="not-loaded" style={{ alignItems: 'center', padding: space.xl, gap: space.md }}>
      <Text
        style={{
          ...typography.body,
          color: error && !said ? colors.red : colors.ink3,
          textAlign: 'center',
        }}
      >
        {said ?? error ?? waitWords(view ?? 'loading')}
      </Text>
      {onRetry && (slow || error || said) ? (
        <Pressable testID="not-loaded-retry" accessibilityRole="button" onPress={onRetry}>
          <Text style={{ ...typography.body, color: colors.ink, fontWeight: '600' }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
