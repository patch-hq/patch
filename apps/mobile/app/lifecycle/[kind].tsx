// A cold-storage screen of the Chats tab (spec/15 ## Lifecycle screens): Hidden,
// Archived, Snoozed, Deleted or Automations, found by its `kind` in the lifecycle
// table. Back always returns to the Chats tab.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { PagedChatList } from '../../src/components/chats/PagedChatList';
import { SnoozedList } from '../../src/components/chats/SnoozedList';
import { useGoBack } from '../../src/lib/goBack';
import { isLifecycleKind, LIFECYCLE_SCREENS } from '../../src/lib/lifecycleScreens';
import { space, typography, useTheme } from '../../src/lib/theme';

export default function LifecycleScreen(): React.ReactElement {
  const colors = useTheme();
  const goBack = useGoBack('/(tabs)/chats');
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  if (!isLifecycleKind(kind)) throw new Error(`unknown lifecycle screen: ${String(kind)}`);
  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.sm }}>
        <Pressable
          onPress={goBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={{ padding: space.sm }}
        >
          <ChevronLeft size={24} color={colors.ink2} />
        </Pressable>
        <Text style={{ ...typography.screenTitle, color: colors.ink }}>
          {LIFECYCLE_SCREENS[kind].title}
        </Text>
      </View>
      {kind === 'snoozed' ? <SnoozedList /> : <PagedChatList kind={kind} />}
    </View>
  );
}
