import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { LOAD_WAITING_WORDS, type LoadView } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/**
 * What a screen says for something it has never loaded, from the `view` `loadView` gave it: waiting for the link
 * (it opens by itself, so no Retry), on its way, slow, or refused. Slow and refused offer Retry (spec/12 § Loading).
 */
export function NotLoaded({
  error = null,
  view,
  away = null,
  onRetry,
}: {
  error?: string | null;
  view?: LoadView;
  /** A Files host that is away, in words (`useHostAway`): said in place of loading and of the refusal it caused. */
  away?: string | null;
  onRetry?: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const said = view === 'waiting' ? null : away;
  const slow = view === 'slow';
  const offline = view === 'waiting';
  return (
    <View testID="not-loaded" style={{ alignItems: 'center', padding: space.xl, gap: space.md }}>
      <Text style={{ ...typography.body, color: error && !said ? colors.red : colors.ink3 }}>
        {said ?? error ?? (offline ? LOAD_WAITING_WORDS : slow ? 'Still loading' : 'Loading…')}
      </Text>
      {onRetry && (slow || error || said) ? (
        <Pressable testID="not-loaded-retry" accessibilityRole="button" onPress={onRetry}>
          <Text style={{ ...typography.body, color: colors.ink, fontWeight: '600' }}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
