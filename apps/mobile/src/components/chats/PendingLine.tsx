// The row's line of what the chat is still waiting for: a wake, watches, sub-agents, an open goal.

import React from 'react';
import { Text, View } from 'react-native';
import { Bot, Clock, Eye, Target } from 'lucide-react-native';
import { inFlightParts, pendingWork, type InFlightPartKind } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { typography, useTheme } from '../../lib/theme';

const ICON: Record<InFlightPartKind, typeof Clock> = {
  wake: Clock,
  watches: Eye,
  agents: Bot,
  goal: Target,
};

export function PendingLine({ row }: { row: ChatRow }): React.ReactElement | null {
  const colors = useTheme();
  const parts = inFlightParts(pendingWork(row));
  if (parts.length === 0) return null;
  return (
    <View
      testID={`row-pending-${row.chatId}`}
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2, marginTop: 3 }}
    >
      {parts.map((p) => {
        const Icon = ICON[p.kind];
        const color = p.kind === 'goal' ? colors.leafSoft : colors.ink3;
        return (
          <View key={p.kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Icon size={13} color={color} />
            <Text numberOfLines={1} style={{ ...typography.meta, color, flexShrink: 1 }}>
              {p.text}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
