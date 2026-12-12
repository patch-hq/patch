// What listens on a webhook: the jobs that fire on it, directly or through a group it is in, and
// the chats subscribed to it (spec/08 § Subscriptions).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import type { Job, WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import { api } from '../../api/rest';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';

export function listeners(
  jobs: readonly Job[],
  address: Pick<WebhookAddressView, 'id' | 'groups'>,
): Job[] {
  return jobs.filter((j) => {
    const t = j.trigger;
    if (t.type !== 'webhook' || j.archived === true) return false;
    return (
      t.address === address.id ||
      (t.group !== undefined && (address.groups ?? []).includes(t.group))
    );
  });
}

export function ListeningTab({
  address,
  groups,
}: {
  address: WebhookAddressView;
  groups: readonly WebhookGroupView[];
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [jobs, setJobs] = React.useState<Job[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    void api
      .listJobs()
      .then((r) => {
        if (live) setJobs(r.jobs as Job[]);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  if (error !== null) return <Text style={{ color: colors.red }}>{error}</Text>;
  if (jobs === null) return <Text style={{ color: colors.ink3 }}>Loading…</Text>;
  const rows = listeners(jobs, address);
  if (rows.length === 0) {
    return (
      <Text testID="wh-no-listeners" style={{ color: colors.ink3 }}>
        Nothing is listening
      </Text>
    );
  }
  return (
    <View
      testID="wh-listening"
      style={{
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        borderRadius: radii.lg - 4,
        overflow: 'hidden',
      }}
    >
      {rows.map((j, i) => {
        const group =
          j.trigger.type === 'webhook' && j.trigger.group !== undefined
            ? groups.find((g) => g.id === (j.trigger as { group?: string }).group)?.name
            : undefined;
        const chatId =
          j.subscription === true && j.action.type === 'message' ? j.action.chatId : undefined;
        return (
          <Pressable
            key={j.id}
            testID={`wh-listener-${j.id}`}
            accessibilityRole="button"
            onPress={() =>
              router.push((chatId ? `/chats/${chatId}` : `/settings/job-editor?id=${j.id}`) as Href)
            }
            style={{
              padding: space.lg - 2,
              gap: 2,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: colors.lineSoft,
            }}
          >
            <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.ink }}>
              {j.name}
            </Text>
            <Text style={{ fontSize: textMin + 1, color: colors.ink3 }}>
              {[
                chatId ? 'Subscription' : 'Job',
                group !== undefined ? `via ${group}` : undefined,
                j.enabled ? undefined : 'Off',
              ]
                .filter((x) => x !== undefined)
                .join(' · ')}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
