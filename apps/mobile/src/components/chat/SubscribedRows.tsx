// What a chat waits for from webhooks (spec/08 § Subscriptions), one row each under the chat
// header, as the goal strip is: "Subscribed", the line the chat gave, and a funnel that shows the
// filter deciding which requests wake it (design phone-chat).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Funnel } from 'lucide-react-native';
import { space, typography, useTheme } from '../../lib/theme';
import {
  selectSubscriptions,
  useSubscriptionsStore,
  type ChatSubscription,
} from '../../stores/subscriptionsStore';

const REFRESH_MS = 30_000;

/** Keeps a chat's subscriptions read from the server: when it opens, and while it stays open. */
export function useChatSubscriptions(chatId: string): ChatSubscription[] {
  const load = useSubscriptionsStore((s) => s.load);
  React.useEffect(() => {
    void load(chatId);
    const t = setInterval(() => void load(chatId), REFRESH_MS);
    return () => clearInterval(t);
  }, [chatId, load]);
  return useSubscriptionsStore(selectSubscriptions(chatId));
}

function Row({ sub }: { sub: ChatSubscription }): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  return (
    <View
      style={{
        backgroundColor: colors.bgSoft,
        borderBottomWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      <View
        testID="subscribed-row"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingHorizontal: space.lg,
          paddingVertical: space.md,
        }}
      >
        <Text style={{ ...typography.body, fontSize: 15, color: colors.ink3 }}>Subscribed</Text>
        <Text
          testID="subscribed-line"
          numberOfLines={1}
          style={{ ...typography.body, fontSize: 15, flex: 1, color: colors.ink }}
        >
          {sub.line}
        </Text>
        <Pressable
          testID="subscribed-filter"
          accessibilityRole="button"
          accessibilityLabel="Filter"
          accessibilityState={{ expanded: open }}
          hitSlop={8}
          onPress={() => setOpen((o) => !o)}
        >
          <Funnel size={15} color={open ? colors.ink : colors.ink3} />
        </Pressable>
      </View>
      {open ? (
        <Text
          testID="subscribed-filter-text"
          selectable
          style={{
            ...typography.code,
            color: colors.ink2,
            paddingHorizontal: space.lg,
            paddingBottom: space.md,
          }}
        >
          {sub.filter ?? 'No filter'}
        </Text>
      ) : null}
    </View>
  );
}

export function SubscribedRows({ chatId }: { chatId: string }): React.ReactElement | null {
  // One not allowed yet is the Allow card's to show, above the composer.
  const subs = useChatSubscriptions(chatId).filter((s) => !s.pending);
  if (subs.length === 0) return null;
  return (
    <View testID="subscribed">
      {subs.map((s) => (
        <Row key={s.jobId} sub={s} />
      ))}
    </View>
  );
}
