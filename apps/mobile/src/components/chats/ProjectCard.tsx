// The two pieces of a project's card that are not chat rows (spec/15 ## Chats tab §
// Projects): its header.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { AlarmClock, Archive } from 'lucide-react-native';
import { useLinkDown } from '@patch/client';
import type { Project } from '../../stores/rosterIndex';
import { archiveAllInProject } from '../../lib/bulkChats';
import { space, typography, useTheme } from '../../lib/theme';
import { showSnoozeSheet } from '../SnoozeSheet';

/** A group's header. A project's also holds the actions that act on the whole project, at its right. */
export function ProjectHeader({
  label,
  project,
}: {
  label: string;
  project?: Project;
}): React.ReactElement {
  const colors = useTheme();
  const linkDown = useLinkDown();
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
          disabled={linkDown}
          onPress={() => void archiveAllInProject(project)}
          style={{ paddingLeft: space.sm, opacity: linkDown ? 0.4 : 1 }}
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
          onPress={() =>
            showSnoozeSheet({
              kind: 'project',
              folder: project.folder,
              hostId: project.hostId,
              name: label,
            })
          }
          style={{ paddingLeft: space.sm }}
        >
          <AlarmClock size={16} color={colors.ink3} />
        </Pressable>
      )}
    </View>
  );
}
