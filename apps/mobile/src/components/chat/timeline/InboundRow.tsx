// spec/15 § Messages not from you — a message that reached this chat from somewhere other than
// the person: another chat's `patch_send_to`, or a turn Patch started itself. One collapsed row
// with a chip saying which ("From" / "Automatic"), the name, a one-line summary and the time; it
// opens to the whole message, and to each note that came with it (a batch of finished chats).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown, ChevronRight, CornerDownRight } from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import {
  inboundChip,
  inboundItems,
  inboundItemSummary,
  inboundNames,
  inboundSummary,
  type Inbound,
  type InboundItem,
} from '@patch/wire/rows';
import { radii, textMin, useTheme } from '../../../lib/theme';
import { type ChatEventEntry } from '@patch/client';
import { LinkedText } from '../../markdown/LinkedText';
import { ChatMarkdown } from '../../ChatMarkdown';
import { useChatName } from '../../AgentMessageCard';
import { clock } from '../status/useAwareItems';
import { ICONS } from './lineIcons';

function Item({ item }: { item: InboundItem }): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  return (
    <View testID="inbound-item">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
      >
        <Text style={{ fontSize: textMin, fontWeight: '600', color: colors.ink }}>
          {item.label}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: textMin, color: colors.ink3 }}>
          {inboundItemSummary(item)}
        </Text>
      </Pressable>
      {open ? (
        <LinkedText
          selectable
          style={{ fontSize: textMin, color: colors.ink2, marginVertical: 4 }}
          text={item.text}
        />
      ) : null}
    </View>
  );
}

function Name({ inbound }: { inbound: Inbound }): React.ReactElement {
  const colors = useTheme();
  const style = { flexShrink: 1, fontSize: 15, fontWeight: '600', color: colors.ink2 } as const;
  return inbound.kind === 'from' ? (
    <FromName chatId={inbound.chatId} title={inbound.title} style={style} />
  ) : (
    <Text testID="inbound-name" numberOfLines={1} style={style}>
      {inbound.what}
    </Text>
  );
}

function FromName({
  chatId,
  title,
  style,
}: {
  chatId: string;
  title: string | null;
  style: object;
}): React.ReactElement {
  return (
    <Text testID="inbound-name" numberOfLines={1} style={style}>
      {useChatName(chatId, title)}
    </Text>
  );
}

export function InboundRow({
  inbound,
  notes = [],
  at,
}: {
  inbound: Inbound;
  notes?: readonly ChatEventEntry[] | undefined;
  at?: number | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const items = inboundItems(notes);
  const Icon = inbound.kind === 'from' ? CornerDownRight : ICONS[inbound.icon];
  const Chevron = open ? ChevronDown : ChevronRight;
  const summary = items.length > 0 ? inboundNames(items) : inboundSummary(inbound);
  return (
    <View
      testID="inbound-row"
      style={{
        marginVertical: 4,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        backgroundColor: colors.bgSoft,
        borderRadius: radii.radius,
      }}
    >
      <Pressable
        testID="inbound-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={{ paddingHorizontal: 12, paddingVertical: 7, gap: 2 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon size={15} color={colors.ink3} strokeWidth={1.75} />
          <View
            style={{
              borderWidth: 1,
              borderColor: colors.lineSoft,
              backgroundColor: colors.bgElevated,
              borderRadius: 999,
              paddingHorizontal: 8,
            }}
          >
            <Text testID="inbound-chip" style={{ fontSize: textMin - 1, color: colors.ink3 }}>
              {inboundChip(inbound)}
            </Text>
          </View>
          <Name inbound={inbound} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
            {at !== undefined ? (
              <Text style={{ fontSize: textMin - 1, color: colors.inkFaint }}>{clock(at)}</Text>
            ) : null}
            <Chevron size={13} color={colors.ink3} />
          </View>
        </View>
        <Text numberOfLines={1} style={{ fontSize: textMin, color: colors.ink3, paddingLeft: 23 }}>
          {summary}
        </Text>
      </Pressable>
      {open ? (
        <View testID="inbound-body" style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 6 }}>
          {items.map((item, i) => (
            <Item key={i} item={item} />
          ))}
          <ChatMarkdown
            content={inbound.kind === 'from' ? inbound.message : inbound.body}
            color={colors.ink2}
          />
          {inbound.kind === 'from' ? (
            <Pressable
              testID="inbound-open-chat"
              accessibilityRole="link"
              onPress={() => router.push(`/chats/${inbound.chatId}` as Href)}
            >
              <Text
                style={{ fontSize: textMin, color: colors.ink, textDecorationLine: 'underline' }}
              >
                Open chat
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
