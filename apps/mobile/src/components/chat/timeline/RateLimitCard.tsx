import React from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Clock } from 'lucide-react-native';
import { CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import {
  errorCopy,
  formatWakeAt,
  harnessForModel,
  limitCardView,
  type OwedLimit,
} from '@patch/wire';
import { api } from '../../../api/rest';
import { fonts, space, useTheme } from '../../../lib/theme';
import {
  type ChatRow,
  draftLinkedChat,
  linkedChatError,
  usePendingSetting,
  useNow,
  changeNow,
} from '@patch/client';
import { useAccountChoice } from '../../../lib/useAccountChoice';
import { useUiStore } from '../../../stores/uiStore';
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
  const pinned = row.preferredAccountId ?? null;
  const { choice, rows } = useAccountChoice({
    pinnedId: pinned,
    ranOnId: row.account?.id,
    model: row.model,
    hostId: row.hostId,
  });
  const view = limitCardView({
    limit,
    choice,
    now,
    formatAt: (at) => formatWakeAt(at, now),
    currentProviderId: harnessForModel(row.model),
    rows,
  });
  // The card goes when the host stops owing the turn; until it says so the buttons wait.
  const choosing = usePendingSetting<string | null>({
    chatId: row.chatId,
    name: 'chat.account',
    valueOf: (b: { preferredAccountId: string | null }) => b.preferredAccountId,
    settled: (value) => pinned === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => useUiStore.getState().pushError(errorCopy.title('accountNotSwitched')),
  });
  const choose = (accountId: string | null): void => {
    changeNow('chat.account', { chatId: row.chatId, preferredAccountId: accountId });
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
      />
      <Row dense testID="rate-limit-next" title={view.next} />
      {view.moves.map((m, i) => (
        <ActionRow
          key={m.id ?? 'auto'}
          testID={`rate-limit-account-${m.id ?? 'auto'}`}
          label={`Use ${m.label}`}
          primary={i === 0}
          disabled={choosing.pending}
          onPress={() => choose(m.id)}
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
  primary = false,
  disabled = false,
  onPress,
}: {
  label: string;
  testID: string;
  primary?: boolean;
  disabled?: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{
        opacity: disabled ? 0.5 : 1,
        marginHorizontal: space.md,
        marginBottom: space.sm,
        paddingVertical: space.sm,
        borderRadius: 8,
        alignItems: 'center',
        ...(primary
          ? { backgroundColor: colors.leaf }
          : { borderWidth: 1, borderColor: colors.divider }),
      }}
    >
      <Text
        style={{
          fontFamily: fonts.bodyMedium,
          fontSize: 15,
          color: primary ? colors.onAccent : colors.ink,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
