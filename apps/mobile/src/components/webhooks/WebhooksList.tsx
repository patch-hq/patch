// Jobs → Webhooks on the phone: every webhook as a row with the groups it is in, and a chip for
// each group to narrow the list (spec/14 § Jobs view — Webhooks; design phone-webhooks).

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import type { WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import { api } from '../../api/rest';
import { groupNames, inGroup } from '../../lib/webhooks';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

export function WebhooksList({ reloadKey }: { reloadKey?: unknown }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [addresses, setAddresses] = React.useState<WebhookAddressView[] | null>(null);
  const [groups, setGroups] = React.useState<WebhookGroupView[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [group, setGroup] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    void Promise.all([api.listAddresses(), api.listWebhookGroups()])
      .then(([a, g]) => {
        if (!live) return;
        setAddresses(a.addresses);
        setGroups(g.groups);
        setError(null);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [reloadKey]);

  if (error !== null) {
    return (
      <Text testID="webhooks-error" style={{ color: colors.red, padding: space.lg }}>
        Failed to load webhooks: {error}
      </Text>
    );
  }
  if (addresses === null) {
    return <Text style={{ color: colors.ink3, padding: space.lg }}>Loading…</Text>;
  }
  const rows = inGroup(addresses, group);
  const chip = (id: string | null, label: string): React.ReactElement => {
    const on = id === group;
    return (
      <Pressable
        key={id ?? 'all'}
        testID={id === null ? 'wh-chip-all' : `wh-chip-${label}`}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        onPress={() => setGroup(id)}
        style={{
          paddingHorizontal: space.md,
          paddingVertical: 5,
          borderWidth: 1,
          borderRadius: radii.pill,
          borderColor: on ? colors.leaf : colors.divider,
          backgroundColor: on ? colors.accentTint : colors.paperRaised,
        }}
      >
        <Text
          style={{
            fontFamily: fonts.body,
            fontSize: textMin + 1,
            color: on ? colors.leafSoft : colors.ink3,
          }}
        >
          {label}
        </Text>
      </Pressable>
    );
  };
  return (
    <View style={{ gap: space.md }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        testID="wh-group-chips"
        contentContainerStyle={{ gap: 6 }}
        style={{ flexGrow: 0 }}
      >
        {chip(null, 'All')}
        {groups.map((g) => chip(g.id, g.name))}
      </ScrollView>
      {rows.length === 0 ? (
        <Text testID="webhooks-empty" style={{ color: colors.ink3 }}>
          No webhooks
        </Text>
      ) : (
        <View
          testID="webhooks-list"
          style={{
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.lineSoft,
            borderRadius: radii.lg - 4,
            overflow: 'hidden',
          }}
        >
          {rows.map((a, i) => {
            const sub = groupNames(a, groups);
            return (
              <Pressable
                key={a.id}
                testID={`webhook-row-${a.id}`}
                accessibilityRole="button"
                accessibilityLabel={`Open webhook ${a.name}`}
                onPress={() => router.push(`/webhooks/${a.id}` as Href)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: space.md,
                  padding: space.lg - 2,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: colors.lineSoft,
                }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.ink }}>
                    {a.name}
                  </Text>
                  {sub !== '' ? (
                    <Text style={{ ...typography.meta, fontSize: 14, color: colors.ink3 }}>
                      {sub}
                    </Text>
                  ) : null}
                </View>
                <ChevronRight size={20} color={colors.ink3} />
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
