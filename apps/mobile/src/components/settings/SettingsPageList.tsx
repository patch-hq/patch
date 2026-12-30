// The Settings pages by group. An orange pip on Updates says something is behind.

import { usePreference } from '@patch/client';
import { SETTINGS_GROUPS, settingsPagesFor } from '@patch/wire/settings';
import { useRouter } from 'expo-router';
import React from 'react';
import { View } from 'react-native';
import { space, useTheme } from '../../lib/theme';
import { SettingsListRow } from './SettingsListRow';
import { GroupLabel } from './ui';
import { useUpdatesBehind } from './VersionSection';

export function SettingsPageList(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const behind = useUpdatesBehind();
  const pages = settingsPagesFor(
    'phone',
    usePreference((p) => p),
  );
  return (
    <>
      {SETTINGS_GROUPS.map((group) => (
        <View key={group} testID={`settings-group-${group}`} style={{ marginTop: space.md }}>
          <View style={{ marginHorizontal: space.xs, marginBottom: -2 }}>
            <GroupLabel>{group}</GroupLabel>
          </View>
          {pages
            .filter((p) => p.group === group)
            .map((p) => (
              <SettingsListRow
                key={p.id}
                testID={`settings-row-${p.id}`}
                accessibilityLabel={p.title}
                title={p.title}
                titleMark={
                  p.experimental === undefined ? undefined : (
                    <View
                      testID={`settings-exp-${p.id}`}
                      accessibilityLabel="Experimental"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 4,
                        backgroundColor: colors.waiting,
                      }}
                    />
                  )
                }
                detail={p.intro === '' ? undefined : p.intro}
                detailTestID={`settings-intro-${p.id}`}
                right={
                  p.id === 'updates' && behind ? (
                    <View
                      testID="settings-updates-pip"
                      accessibilityLabel="Something is behind"
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: colors.waiting,
                        marginRight: space.md,
                      }}
                    />
                  ) : undefined
                }
                onPress={() =>
                  router.push({ pathname: '/settings/[page]', params: { page: p.id } })
                }
              />
            ))}
        </View>
      ))}
    </>
  );
}
