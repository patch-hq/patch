import React from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Clock } from 'lucide-react-native';
import {
  accountRows,
  errorCopy,
  formatWakeAt,
  harnessForModel,
  limitCardView,
  limitControls,
  limitNextText,
  type OwedLimit,
} from '@patch/wire';
import { api } from '../../../api/rest';
import { getWs } from '../../../api/ws';
import { draftLinkedChat, linkedChatError } from '../../../lib/linkedChat';
import { fonts, space, useTheme } from '../../../lib/theme';
import { usePresenceStore } from '../../../stores/presenceStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import type { ChatRow } from '../../../stores/types';
import { useUiStore } from '../../../stores/uiStore';
import { useNow } from '../../CallParts';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';

/** The usage limit holding the owed turn: why, when it lifts, and the ways past it (spec/12 § A usage or rate limit). */
export function RateLimitCard({ row }: { row: ChatRow }): React.ReactElement | null {
  const limit = row.chatStatus?.limit;
  return limit ? <Card row={row} limit={limit} /> : null;
}

function Card({ row, limit }: { row: ChatRow; limit: OwedLimit }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const now = useNow(true, 10_000);
  const secrets = useSettingsStore((s) => s.data?.shared?.secrets);
  const hosts = usePresenceStore((s) => s.hosts);
  const view = limitCardView(limit, now, (at) => formatWakeAt(at, now));
  const controls = limitControls({
    now,
    resetsAt: view.resetsAt,
    currentAccountId: limit.accountId ?? row.account?.id,
    currentProviderId: harnessForModel(row.model),
    rows: accountRows(hosts, secrets ? { secrets } : null),
    overageBlocked: limit.overageBlocked === true,
    limitNext: limit.next,
    creditReturned: limit.creditReturned === true,
    formatAt: (at) => formatWakeAt(at, now),
  });
  const noNextAccount = limit.next === 'other_account' && controls.onlyAccount;
  const nextLine = noNextAccount
    ? 'This is your only account. Add another to carry on now, or wait for the reset.'
    : limitNextText(limit.next, limit.creditReturned === true);

  const send = (): void => getWs().send({ type: 'chat.resume_now_request', chatId: row.chatId });
  // Moving the chat is the way past the limit, so it re-sends the turn: Send itself waits for a reset
  // the other account does not have.
  const chooseAccount = (accountId: string): void => {
    getWs().send({
      type: 'chat.account_request',
      chatId: row.chatId,
      preferredAccountId: accountId,
    });
    send();
  };
  // spec/04 § Provider switches: another provider is a new chat linked to this one.
  const chooseProvider = (providerId: string): void => {
    const fail = (detail: string, title: 'noModelAvailable' | 'linkedChatFailed'): void =>
      useUiStore.getState().pushError(errorCopy.title(title), { detail });
    api
      .models(row.hostId)
      .then((r) => {
        const model = (r.models ?? []).find((m) => harnessForModel(m.id) === providerId);
        if (!model) return fail(providerId, 'noModelAvailable');
        return draftLinkedChat(row.chatId, model.id).then((route) => router.push(route as Href));
      })
      .catch((err: unknown) => fail(linkedChatError(err), 'linkedChatFailed'));
  };

  return (
    <Group testID="rate-limit-card" style={{ marginBottom: space.sm }}>
      <Row
        leading={<Clock size={18} color={colors.ink3} />}
        title={view.heading}
        titleTestID="rate-limit-heading"
        subtitle={view.countdown ?? undefined}
        subtitleTestID="rate-limit-countdown"
        right={
          <Pressable
            testID="rate-limit-send"
            accessibilityRole="button"
            accessibilityState={{ disabled: !controls.send.enabled }}
            disabled={!controls.send.enabled}
            onPress={send}
            hitSlop={8}
          >
            <Text
              style={{
                fontFamily: fonts.bodyMedium,
                fontSize: 15,
                color: controls.send.enabled ? colors.leaf : colors.ink3,
              }}
            >
              {view.sendLabel}
            </Text>
          </Pressable>
        }
      />
      {nextLine === null ? null : <Row dense testID="rate-limit-next" title={nextLine} />}
      {controls.account.options.map((o) => (
        <Row
          key={o.id}
          dense
          testID={`rate-limit-account-${o.id}`}
          title={`Continue on ${o.label}`}
          onPress={() => chooseAccount(o.id)}
        />
      ))}
      {controls.provider.options.map((o) => (
        <Row
          key={o.id}
          dense
          testID={`rate-limit-provider-${o.id}`}
          title={`Switch to ${o.label}`}
          onPress={() => chooseProvider(o.id)}
        />
      ))}
      {noNextAccount ? (
        <Row
          dense
          testID="rate-limit-add-account"
          title="Add an account"
          onPress={() => router.push('/(tabs)/settings')}
        />
      ) : null}
    </Group>
  );
}
