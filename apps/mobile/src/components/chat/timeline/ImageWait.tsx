import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { RotateCw } from 'lucide-react-native';
import { useLinkDown, useRetryView } from '@patch/client';
import { resolveTheme, useTheme } from '../../../lib/theme';
import { NotLoaded } from '../../NotLoaded';
import { Spinner } from '../../ui/Spinner';

/**
 * What an image's box shows until the image does (spec/15 § Images). One that failed while the link was down
 * is asked for again when it is back. `error` is said as it is. `small` has no room for words.
 */
export function ImageWait({
  error,
  small,
  onShade = false,
  onRetry,
}: {
  error: string | null;
  small: boolean;
  /** It sits on the image viewer's dark ground, whatever the scheme. */
  onShade?: boolean;
  onRetry: () => void;
}): React.ReactElement {
  const theme = useTheme();
  const colors = onShade ? resolveTheme('dark') : theme;
  const linkDown = useLinkDown();
  const { view, retry } = useRetryView(
    { hasValue: false, pending: error === null, error },
    onRetry,
  );
  React.useEffect(() => {
    if (!linkDown && error !== null) retry();
  }, [linkDown]);
  const stopped = view === 'failed' || view === 'slow';
  return (
    <View
      testID={`image-${view}`}
      style={{
        ...StyleSheet.absoluteFill,
        alignItems: 'center',
        justifyContent: 'center',
        ...(onShade ? {} : { backgroundColor: colors.paper }),
      }}
    >
      {small && stopped ? (
        <Pressable
          testID="image-retry"
          accessibilityRole="button"
          accessibilityLabel={view === 'failed' ? `${error}. Retry` : 'Retry'}
          onPress={retry}
          style={{ ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }}
        >
          <RotateCw size={18} color={view === 'failed' ? colors.red : colors.ink2} />
        </Pressable>
      ) : small || view === 'loading' ? (
        <Spinner color={colors.ink2} size={small ? 16 : 24} />
      ) : (
        <NotLoaded
          view={view}
          error={view === 'failed' ? error : null}
          onShade={onShade}
          onRetry={retry}
        />
      )}
    </View>
  );
}
