// Settings tab (design/settings-redesign, phone layout): the title, the search field, then the
// pages as a grouped list, or the search's results while it holds something. Each opens a page
// as its own screen (app/settings/[page].tsx).
//
// This screen also keeps the shared `/api/settings` read fresh while the app
// is open (web polls it every 15s; so does this). It stays mounted under the
// pages pushed from it, so they read a current copy too.
//
// The tab bar below this screen already clears the system navigation bar, so
// the list pads only its own spacing at the bottom — the inset is counted once.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { ScrollView, Text } from 'react-native';
import { fonts, radii, space, textMin, useTheme } from '../../src/lib/theme';
import { SettingsPageList } from '../../src/components/settings/SettingsPageList';
import {
  SettingsSearchField,
  SettingsSearchResults,
} from '../../src/components/settings/SettingsSearch';

/** How often the shared `/api/settings` read is refreshed — web's interval. */
const SETTINGS_REFRESH_MS = 15_000;

export default function SettingsScreen(): React.ReactElement {
  const colors = useTheme();
  const [query, setQuery] = React.useState('');
  // The server cannot read its stored accounts and keys, so no host is sent settings.
  const problem = usePreferencesStore((s) => s.shared?.problem);

  React.useEffect(() => {
    const load = (): void => void usePreferencesStore.getState().load();
    load();
    const timer = setInterval(load, SETTINGS_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <ScrollView
      testID="settings-list"
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: colors.paper }}
      contentContainerStyle={{
        paddingHorizontal: space.md,
        paddingTop: space.lg,
        paddingBottom: space.xl,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{
          fontFamily: fonts.display,
          fontSize: 26,
          lineHeight: 34,
          color: colors.ink,
          marginHorizontal: space.xs,
          marginBottom: space.sm,
        }}
      >
        Settings
      </Text>
      {problem ? (
        <Text
          testID="settings-secrets-problem"
          accessibilityRole="alert"
          style={{
            fontFamily: fonts.body,
            fontSize: textMin,
            lineHeight: 18,
            color: colors.ink2,
            backgroundColor: colors.waitingTint,
            borderRadius: radii.sm,
            paddingVertical: space.sm,
            paddingHorizontal: space.md,
            marginHorizontal: space.xs,
            marginTop: space.sm,
          }}
        >
          {problem}
        </Text>
      ) : null}
      <SettingsSearchField query={query} onChange={setQuery} />
      {query.trim() === '' ? <SettingsPageList /> : <SettingsSearchResults query={query} />}
    </ScrollView>
  );
}
