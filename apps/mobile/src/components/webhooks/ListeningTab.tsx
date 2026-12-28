// What listens on a webhook: the jobs that fire on it, directly or through a group it is in, and
// the chats subscribed to it (spec/08 § Subscriptions).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import type {
  Job,
  WebhookAddressView,
  WebhookGroupView,
  WebhookSubscriptionRow,
} from '@patch/wire/jobs';
import { combineViews, useScreenLoad } from '@patch/client';
import { NotLoaded } from '../NotLoaded';
import { OutsideAccessRow } from './OutsideAccessRow';
import { useJobs } from '../../lib/useJobs';
import { api } from '../../api/rest';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';

export function subscribersOf(
  rows: readonly WebhookSubscriptionRow[],
  address: Pick<WebhookAddressView, 'id' | 'groups'>,
): WebhookSubscriptionRow[] {
  return rows.filter(
    (s) =>
      s.webhook?.id === address.id ||
      (s.group !== undefined && (address.groups ?? []).includes(s.group.id)),
  );
}

export function listeners(
  jobs: readonly Job[],
  address: Pick<WebhookAddressView, 'id' | 'groups'>,
): Job[] {
  return jobs.filter((j) => {
    const t = j.trigger;
    // A subscription made by `patch watch webhook` is also listed as a job; the records are read from their own list.
    if (t.type !== 'webhook' || j.archived === true || j.subscription === true) return false;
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
  const held = useJobs();
  const jobsError = held.error;
  const jobs = held.jobs as Job[] | undefined;
  const subsLoad = useScreenLoad('subscriptions', () =>
    api.listWebhookSubscriptions().then((s) => s.subscriptions),
  );
  const subs = subsLoad.value;
  const view = combineViews(held.view, subsLoad.view);
  if (jobs === undefined || subs === undefined) {
    return (
      <NotLoaded
        view={view}
        error={view === 'failed' ? (subsLoad.error ?? jobsError) : null}
        onRetry={() => void Promise.all([held.retry(), subsLoad.retry()])}
      />
    );
  }
  const rows = listeners(jobs, address);
  const subscribers = subscribersOf(subs, address);
  if (rows.length === 0 && subscribers.length === 0) {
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
        return (
          <Row
            key={j.id}
            testID={`wh-listener-${j.id}`}
            first={i === 0}
            title={j.name}
            detail={[
              'Job',
              group !== undefined ? `via ${group}` : undefined,
              j.enabled ? undefined : 'Off',
            ]}
            href={`/settings/job-editor?id=${j.id}`}
          />
        );
      })}
      {subscribers.map((s, i) => (
        <View key={s.id}>
          <Row
            testID={`wh-listener-${s.id}`}
            first={rows.length === 0 && i === 0}
            title={s.description}
            detail={[
              'Subscription',
              s.group !== undefined ? `via ${s.group.name}` : undefined,
              s.pending ? 'Waiting for Allow' : undefined,
            ]}
            href={`/chats/${s.chatId}`}
          />
          <View style={{ paddingHorizontal: space.lg - 2 }}>
            <OutsideAccessRow
              id={s.id}
              access={s.outsideAccess}
              changed={() => void subsLoad.retry()}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

function Row({
  testID,
  first,
  title,
  detail,
  href,
}: {
  testID: string;
  first: boolean;
  title: string;
  detail: readonly (string | undefined)[];
  href: string;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={() => router.push(href as Href)}
      style={{
        padding: space.lg - 2,
        gap: 2,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: colors.lineSoft,
      }}
    >
      <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.ink }}>{title}</Text>
      <Text style={{ fontSize: textMin + 1, color: colors.ink3 }}>
        {detail.filter((x) => x !== undefined).join(' · ')}
      </Text>
    </Pressable>
  );
}
