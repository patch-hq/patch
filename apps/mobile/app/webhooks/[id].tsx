// One webhook on the phone (design phone-requests): its request log, what listens on it, and its
// settings. Pushed over the tabs from Jobs → Webhooks, so it pads past the system navigation bar
// itself, once (spec/15 § Safe area).

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft } from 'lucide-react-native';
import { NotLoaded } from '../../src/components/NotLoaded';
import { useWebhooks } from '../../src/lib/useWebhooks';
import { useGoBack } from '../../src/lib/goBack';
import { fonts, space, textMin, useTheme } from '../../src/lib/theme';
import { useRaisedStatusBar } from '../../src/lib/statusBarTone';
import { ListeningTab } from '../../src/components/webhooks/ListeningTab';
import { RequestsTab } from '../../src/components/webhooks/RequestsTab';
import { Seg } from '../../src/components/webhooks/Seg';
import { SettingsTab } from '../../src/components/webhooks/SettingsTab';

type Tab = 'requests' | 'listening' | 'settings';
const TABS = [
  { id: 'requests', label: 'Requests' },
  { id: 'listening', label: 'Listening' },
  { id: 'settings', label: 'Settings' },
] as const;

export default function WebhookScreen(): React.ReactElement {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const goBack = useGoBack('/(tabs)/jobs');
  useRaisedStatusBar();
  const [tab, setTab] = React.useState<Tab>('requests');
  const load = useWebhooks();
  const address = load.value?.addresses.find((x) => x.id === id) ?? null;
  const groups = load.value?.groups ?? [];

  return (
    <View testID="webhook-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          backgroundColor: colors.paperRaised,
          borderBottomWidth: 1,
          borderColor: colors.lineSoft,
        }}
      >
        <Pressable
          testID="webhook-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={space.sm}
          onPress={goBack}
          style={{ padding: space.xs }}
        >
          <ChevronLeft size={24} color={colors.ink2} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: fonts.body, fontSize: textMin + 1, color: colors.ink3 }}>
            Webhook
          </Text>
          <Text
            testID="webhook-title"
            accessibilityRole="header"
            numberOfLines={1}
            style={{ fontFamily: fonts.display, fontSize: 22, lineHeight: 28, color: colors.ink }}
          >
            {address?.name ?? ''}
          </Text>
        </View>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: space.md,
          gap: space.md,
          paddingBottom: insets.bottom + space.lg,
        }}
      >
        <Seg<Tab> options={TABS} value={tab} onChange={setTab} testID="webhook-tabs" />
        {load.value !== undefined && address === null ? (
          <Text testID="webhook-error" style={{ color: colors.red }}>
            This webhook no longer exists.
          </Text>
        ) : address === null ? (
          <NotLoaded
            view={load.view}
            error={load.view === 'failed' ? load.error : null}
            onRetry={() => void load.retry()}
          />
        ) : tab === 'requests' ? (
          <RequestsTab address={address.id} />
        ) : tab === 'listening' ? (
          <ListeningTab address={address} groups={groups} />
        ) : (
          <SettingsTab address={address} onChanged={() => void load.retry()} />
        )}
      </ScrollView>
    </View>
  );
}
