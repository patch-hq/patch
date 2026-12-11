// The two pieces of a project's card that are not chat rows (spec/15 ## Chats tab §
// Projects): its header, and the "N snoozed" line at the foot of the card.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { AlarmClock, Archive } from 'lucide-react-native';
import type { Project } from '../../stores/rosterIndex';
import { archiveAllInProject } from '../../lib/bulkChats';
import type { CardPos } from '../../lib/chatList';
import { space, typography, useTheme } from '../../lib/theme';
import { showSnoozeSheet } from '../SnoozeSheet';
import { CardRow } from './Card';

/** A group's header. A project's also holds the actions that act on the whole project, at its right. */
export function ProjectHeader({
  label,
  project,
}: {
  label: string;
  project?: Project;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      accessibilityRole="header"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.lg,
        paddingTop: space.lg,
        paddingBottom: space.sm,
      }}
    >
      <Text
        numberOfLines={1}
        ellipsizeMode="head"
        style={{ ...typography.sectionHeader, color: colors.ink2, flexShrink: 1 }}
      >
        {label}
      </Text>
      <View style={{ flex: 1 }} />
      {project === undefined ? null : (
        <Pressable
          testID={`folder-archive-${project.folder}`}
          accessibilityRole="button"
          accessibilityLabel={`Archive all in ${label}`}
          hitSlop={10}
          onPress={() => void archiveAllInProject(project)}
          style={{ paddingLeft: space.sm }}
        >
          <Archive size={16} color={colors.ink3} />
        </Pressable>
      )}
      {project === undefined ? null : (
        <Pressable
          testID={`folder-snooze-${project.folder}`}
          accessibilityRole="button"
          accessibilityLabel={`Snooze all in ${label}`}
          hitSlop={10}
          onPress={() => showSnoozeSheet({ kind: 'project', project, name: label })}
          style={{ paddingLeft: space.sm }}
        >
          <AlarmClock size={16} color={colors.ink3} />
        </Pressable>
      )}
    </View>
  );
}

/** A project's snoozed chats as one line closing its card: "2 snoozed · back Thu 11:00". It opens Snoozed, where they are. */
export function SnoozedLine({
  project,
  count,
  back,
  pos,
}: {
  project: Project;
  count: string;
  back: string;
  pos: CardPos;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <CardRow
      pos={pos}
      testID={`folder-snoozed-${project.folder}`}
      onPress={() => router.push('/lifecycle/snoozed' as Href)}
    >
      <AlarmClock size={16} color={colors.ink3} />
      <Text style={{ ...typography.secondary, color: colors.ink3 }}>{`${count} · ${back}`}</Text>
    </CardRow>
  );
}
