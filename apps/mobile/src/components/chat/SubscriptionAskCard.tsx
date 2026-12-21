// The card a chat shows above its composer when it asked to subscribe to a webhook and is not
// allowed yet: one sentence, Refuse or Allow (spec/08 § Chat access; design phone-ask). Where it
// stands is the server's: Allow switches on every subscription the chat was waiting on, Refuse
// deletes it.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { api } from '../../api/rest';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import {
  selectSubscriptions,
  useSubscriptionsStore,
  type ChatSubscription,
} from '../../stores/subscriptionsStore';

function Ask({ sub, chatId }: { sub: ChatSubscription; chatId: string }): React.ReactElement {
  const colors = useTheme();
  const load = useSubscriptionsStore((s) => s.load);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const answer = (a: 'allow' | 'deny'): void => {
    setBusy(true);
    setError(null);
    void api
      .answerWebhookSubscription(sub.jobId, a)
      .then(() => load(chatId))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const button = (label: string, a: 'allow' | 'deny', primary: boolean): React.ReactElement => (
    <Pressable
      testID={`webhook-subscription-${a}`}
      accessibilityRole="button"
      disabled={busy}
      onPress={() => answer(a)}
      style={{
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        borderRadius: radii.radius,
        borderWidth: primary ? 0 : 1,
        borderColor: colors.lineSoft,
        backgroundColor: primary ? colors.leaf : colors.bgSoft,
        opacity: busy ? 0.6 : 1,
      }}
    >
      <Text
        style={{
          fontFamily: fonts.body,
          fontSize: textMin + 1,
          color: primary ? colors.onAccent : colors.ink,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
  return (
    <View
      testID="webhook-subscription-card"
      style={{
        marginHorizontal: space.md,
        marginBottom: space.sm,
        paddingTop: 14,
        paddingHorizontal: space.lg,
        paddingBottom: space.md,
        gap: space.md,
        borderRadius: radii.lg - 4,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        backgroundColor: colors.bgSoft,
      }}
    >
      <Text style={{ ...typography.body, fontSize: 15, lineHeight: 22, color: colors.ink }}>
        {'Subscribe to the '}
        <Text style={{ fontFamily: fonts.bodyBold }}>{sub.target}</Text>
        {sub.targetKind === 'group' ? ' webhooks' : ' webhook'}
        {` for ${sub.line}?`}
      </Text>
      {error !== null ? (
        <Text testID="webhook-subscription-error" style={{ color: colors.red }}>
          {error}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm }}>
        {button('Refuse', 'deny', false)}
        {button('Allow', 'allow', true)}
      </View>
    </View>
  );
}

export function SubscriptionAskCards({ chatId }: { chatId: string }): React.ReactElement | null {
  const subs = useSubscriptionsStore(selectSubscriptions(chatId));
  const pending = subs.filter((s) => s.pending);
  if (pending.length === 0) return null;
  return (
    <>
      {pending.map((s) => (
        <Ask key={s.jobId} sub={s} chatId={chatId} />
      ))}
    </>
  );
}
