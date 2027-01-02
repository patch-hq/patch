// A request waiting for a person (spec/14 § Requests, spec/15 § Decision cards): its title and values as plain text, then
// Allow once and Deny. What it says comes with the request; nothing here words it. The values are an agent's, so they
// are only ever drawn as text.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { ChevronDown, Check, SlidersHorizontal } from 'lucide-react-native';
import {
  answerRequest,
  api,
  cardShown,
  screenNeedsLine,
  useAnswerState,
  useChatStore,
  useHostName,
  useScreenLoad,
  type DockItem,
  type OpenRequest,
} from '@patch/client';
import { radii, space, textMin, typography, useTheme } from '../../../lib/theme';
import { AnchoredMenu } from '../../AnchoredMenu';
import { CardIcon } from '../../InboxCardHead';
import { usePopover } from '../../ui/Popover';
import { CardDetails } from '../CardDetails';
import { DockButton } from './DockButton';
import { DockFrame } from './DockFrame';
import { DockHead } from './DockHead';

export const AGENT_ACCESS_HREF = '/settings/agent-access' as Href;

function Answers({
  request,
  deny,
}: {
  request: OpenRequest;
  /** Deny with the words the composer holds as the reason. */
  deny: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const menu = usePopover();
  const state = useAnswerState(request);
  const { buttons, levels } = request;
  const off = state.busy || !state.canGive({ allow: true });
  const split = { minHeight: 48, justifyContent: 'center' as const, alignItems: 'center' as const };
  return (
    <View style={{ gap: space.sm }}>
      {state.note || state.held ? (
        <Text
          testID={state.held ? 'request-held' : 'request-note'}
          accessibilityRole="alert"
          style={{ ...typography.meta, color: state.held ? colors.ink3 : colors.red }}
        >
          {state.held ? 'Waiting to send: you are offline.' : state.note}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <View style={{ flex: 1, flexDirection: 'row', gap: 1 }}>
          <DockButton
            testID="request-allow"
            text={buttons.allow}
            primary
            disabled={off}
            onPress={() => void answerRequest(request, { allow: true })}
          />
          {levels.length > 0 ? (
            <Pressable
              ref={menu.ref}
              testID="request-levels"
              accessibilityRole="button"
              accessibilityLabel="Allow for longer"
              disabled={state.busy}
              onPress={menu.open}
              style={{
                ...split,
                width: 48,
                borderRadius: radii.pill,
                backgroundColor: colors.leaf,
                opacity: state.busy ? 0.4 : 1,
              }}
            >
              <ChevronDown size={18} color={colors.onAccent} />
            </Pressable>
          ) : null}
        </View>
        <DockButton
          testID="request-deny"
          text={buttons.deny}
          disabled={state.sent}
          onPress={deny}
        />
      </View>
      <AnchoredMenu
        of={menu}
        items={levels.map((l) => ({
          id: l.level,
          label: l.label,
          disabled: !state.canGive({ allow: true, level: l.level }),
          testID: `request-level-${l.level}`,
          icon: Check,
        }))}
        onSelect={(id) => {
          const level = levels.find((l) => l.level === id);
          if (level) void answerRequest(request, { allow: true, level: level.level });
        }}
      />
    </View>
  );
}

/** What the computer still needs before screen control can work, so the person knows before they allow it. */
function ScreenNeeds({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const hostName = useHostName(hostId);
  const { value } = useScreenLoad('computer-use', async () => (await api.computerUse()).hosts);
  const line = screenNeedsLine(value?.find((h) => h.hostId === hostId)?.screen?.blocked, hostName);
  if (line === null) return null;
  return (
    <Text testID="screen-needs" style={{ fontSize: textMin, color: colors.ink3 }}>
      {line}
    </Text>
  );
}

export function RequestCard({
  chatId,
  deckKey,
  item,
  items,
  deny,
  onceOnly = false,
}: {
  chatId: string;
  deckKey: string;
  item: Extract<DockItem, { kind: 'request' }>;
  items: readonly DockItem[];
  deny: () => void;
  /** Allow once and Deny only: no wider level, and no way to Agent access settings. A voice-only app's. */
  onceOnly?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const request = onceOnly ? { ...item.request, levels: [] } : item.request;
  const { title, about, details } = request;
  // Counted from when it is first drawn: a press that lands as a card takes another's place is not for this one.
  React.useEffect(() => cardShown(request.requestId), [request.requestId]);
  return (
    <DockFrame
      chatId={chatId}
      testID="request-card"
      alone={onceOnly}
      head={
        <DockHead
          deckKey={deckKey}
          items={items}
          currentId={item.id}
          lead="Paused until you answer"
          actions={
            onceOnly ? null : (
              <CardIcon
                testID="request-settings"
                label="Agent access settings"
                icon={SlidersHorizontal}
                onPress={() => router.push(AGENT_ACCESS_HREF)}
              />
            )
          }
        />
      }
    >
      <View style={{ gap: space.sm }}>
        <Text
          testID="request-title"
          accessibilityRole="header"
          style={{ ...typography.rowTitle, color: colors.ink }}
        >
          {title}
        </Text>
        {about === undefined ? null : (
          <Text style={{ fontSize: textMin, color: colors.ink3 }}>{about}</Text>
        )}
        {request.screen ? <ScreenNeeds chatId={request.chatId} /> : null}
        {details.length > 0 ? <CardDetails details={details} /> : null}
      </View>
      <Answers request={request} deny={deny} />
    </DockFrame>
  );
}
