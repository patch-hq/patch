// Where a setting sits on its page, so a search result can land on it (`?setting=<id>`): the page
// scrolls to it and tints it for a moment.

import type { SettingId } from '@patch/wire/settings';
import { useLocalSearchParams } from 'expo-router';
import React from 'react';
import { View, type HostInstance } from 'react-native';
import { JUMP_HIGHLIGHT_MS } from '../../lib/chatJump';
import { useTheme } from '../../lib/theme';

/** Scrolls the page to a view on it. */
export const RevealContext = React.createContext<(view: HostInstance) => void>(() => {});

export function SettingAnchor({
  id,
  children,
}: {
  id: SettingId;
  children: React.ReactNode;
}): React.ReactElement {
  const { setting } = useLocalSearchParams<{ setting?: string }>();
  return setting === id ? <Landing id={id}>{children}</Landing> : <View>{children}</View>;
}

function Landing({
  id,
  children,
}: {
  id: SettingId;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const reveal = React.useContext(RevealContext);
  const view = React.useRef<HostInstance>(null);
  const landed = React.useRef(false);
  const [tinted, setTinted] = React.useState(true);
  React.useEffect(() => {
    const timer = setTimeout(() => setTinted(false), JUMP_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View
      ref={view}
      testID={`setting-landed-${id}`}
      onLayout={() => {
        if (landed.current || view.current === null) return;
        landed.current = true;
        reveal(view.current);
      }}
    >
      {children}
      {tinted ? (
        <View
          testID="setting-landed-tint"
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: colors.leaf,
            opacity: 0.16,
          }}
        />
      ) : null}
    </View>
  );
}
