import React, { type ReactElement } from 'react';
import { FlatList, Pressable, Text } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Clock, Pause, type LucideIcon } from 'lucide-react-native';
import type { AgentEntry, AgentState } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { Spinner } from '../ui/Spinner';

const HEIGHT = 32;

const keyOf = (agent: AgentEntry): string => agent.id;

/** `waiting` is on the person, so it is amber; `paused` is muted; a working agent turns. */
function Block({ agent }: { agent: AgentEntry }): ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const tone: Record<AgentState, { ground: string; ink: string; icon: LucideIcon | null }> = {
    working: { ground: colors.accentTint, ink: colors.leaf, icon: null },
    waiting: { ground: colors.waitingTint, ink: colors.waiting, icon: Clock },
    paused: { ground: colors.paperRaised, ink: colors.ink3, icon: Pause },
  };
  const { ground, ink, icon: Icon } = tone[agent.state];
  return (
    <Pressable
      testID={`agent-block-${agent.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${agent.label}, ${agent.state}`}
      onPress={() => router.push(`/chats/${agent.id}` as Href)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.xs + 2,
        height: HEIGHT,
        maxWidth: 180,
        paddingHorizontal: space.md,
        borderRadius: radii.radius,
        backgroundColor: ground,
      }}
    >
      {Icon ? <Icon size={14} color={ink} /> : <Spinner size={14} color={ink} />}
      <Text numberOfLines={1} style={{ ...typography.meta, flexShrink: 1, color: ink }}>
        {agent.label}
      </Text>
    </Pressable>
  );
}

/** The chat's agents as one slim row above the composer; each opens the agent's own chat. Nothing when there are none. */
export function AgentRow({ agents }: { agents: readonly AgentEntry[] }): ReactElement | null {
  if (agents.length === 0) return null;
  return (
    <FlatList
      testID="agent-row"
      horizontal
      data={agents}
      keyExtractor={keyOf}
      renderItem={({ item }) => <Block agent={item} />}
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, marginBottom: space.sm }}
      contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.md }}
    />
  );
}
