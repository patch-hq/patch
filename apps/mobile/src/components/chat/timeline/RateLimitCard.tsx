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
  const view = limitCardView({
    limit,
    now,
    formatAt: (at) => formatWakeAt(at, now),
    pinnedAccountId: row.preferredAccountId ?? null,
    currentProviderId: harnessForModel(row.model),
    rows: accountRows(hosts, secrets ? { secrets } : null),
  });

  // The person is choosing another account for this chat: the host carries on at once if it has credit.
  const moveTo = (accountId: string): void =>
    getWs().send({
      type: 'chat.account_request',
      chatId: row.chatId,
      preferredAccountId: accountId,
    });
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
      />
      <Row dense testID="rate-limit-next" title={view.next} />
      {view.moves.map((m) => (
        <ActionRow
          key={m.id}
          testID={`rate-limit-account-${m.id}`}
          label={m.text}
          onPress={() => moveTo(m.id)}
        />
      ))}
      {view.providers.map((p) => (
        <ActionRow
          key={p.id}
          testID={`rate-limit-provider-${p.id}`}
          label={`Switch to ${p.label}`}
          onPress={() => chooseProvider(p.id)}
        />
      ))}
    </Group>
  );
}

/** A button drawn as one: filled with the accent, so it does not read as another line of text. */
function ActionRow({
  label,
  testID,
  onPress,
}: {
  label: string;
  testID: string;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        marginHorizontal: space.md,
        marginBottom: space.sm,
        paddingVertical: space.sm,
        borderRadius: 8,
        alignItems: 'center',
        backgroundColor: colors.leaf,
      }}
    >
      <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.onAccent }}>
        {label}
      </Text>
    </Pressable>
  );
}
