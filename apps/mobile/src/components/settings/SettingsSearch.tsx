// Search over every setting (spec/14 § `/settings` details → Search): the field under the Settings
// title, and the results that stand in for the page list while it holds something.

import { usePreference } from '@patch/client';
import { highlightRanges } from '@patch/wire';
import { searchSettings, settingsTerms } from '@patch/wire/settings';
import { useRouter } from 'expo-router';
import { Search, X } from 'lucide-react-native';
import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { fonts, radii, space, useTheme } from '../../lib/theme';
import { Marked } from '../ui/Marked';
import { SettingsListRow } from './SettingsListRow';

export function SettingsSearchField({
  query,
  onChange,
}: {
  query: string;
  onChange: (query: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        marginHorizontal: space.xs,
        marginTop: space.xs,
        paddingHorizontal: space.md,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        borderRadius: radii.lg,
        backgroundColor: colors.paperRaised,
      }}
    >
      <Search size={18} color={colors.ink3} />
      <TextInput
        testID="settings-search"
        accessibilityLabel="Search settings"
        placeholder="Search settings"
        placeholderTextColor={colors.ink3}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        value={query}
        onChangeText={onChange}
        style={{
          flex: 1,
          minHeight: 46,
          paddingVertical: 0,
          color: colors.ink,
          fontFamily: fonts.body,
          fontSize: 15,
        }}
      />
      {query === '' ? null : (
        <Pressable
          testID="settings-search-clear"
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          hitSlop={space.md}
          onPress={() => onChange('')}
        >
          <X size={18} color={colors.ink3} />
        </Pressable>
      )}
    </View>
  );
}

export function SettingsSearchResults({ query }: { query: string }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const settings = usePreference((p) => p);
  const terms = settingsTerms(query);
  const hits = searchSettings(query, 'phone', settings);
  if (hits.length === 0) {
    return (
      <Text
        testID="settings-search-none"
        accessibilityLiveRegion="polite"
        style={{
          fontFamily: fonts.body,
          fontSize: 15,
          lineHeight: 21,
          color: colors.ink3,
          marginTop: space.lg,
          marginHorizontal: space.xs,
        }}
      >
        No setting matches “{query.trim()}”
      </Text>
    );
  }
  return (
    <View testID="settings-search-results" style={{ marginTop: space.md }}>
      {hits.map((hit) => (
        <SettingsListRow
          key={`${hit.pageId}/${hit.setting ?? ''}/${hit.title}`}
          testID="settings-search-hit"
          accessibilityLabel={hit.detail === '' ? hit.title : `${hit.title}, ${hit.detail}`}
          title={<Marked text={hit.title} ranges={highlightRanges(hit.title, terms)} />}
          detail={
            hit.detail === '' ? undefined : (
              <Marked text={hit.detail} ranges={highlightRanges(hit.detail, terms)} />
            )
          }
          onPress={() =>
            router.push({
              pathname: '/settings/[page]',
              params: {
                page: hit.pageId,
                ...(hit.setting === undefined ? {} : { setting: hit.setting }),
              },
            })
          }
        />
      ))}
    </View>
  );
}
