// A titled card of rows on the Files top level and its sheets. With `onToggle` its heading folds it.

import React from 'react';
import { Pressable, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { SectionHeader } from '../ui/SectionHeader';
import { Group } from '../ui/Group';
import { space, useTheme } from '../../lib/theme';

export function Section({
  title,
  children,
  open = true,
  onToggle,
  testID,
}: {
  title: string;
  children: React.ReactNode;
  open?: boolean;
  onToggle?(): void;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View style={{ marginTop: space.lg }}>
      {onToggle ? (
        <Pressable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded: open }}
          onPress={onToggle}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <SectionHeader title={title} action={<Chevron size={18} color={colors.ink3} />} />
        </Pressable>
      ) : (
        <SectionHeader title={title} />
      )}
      {open ? <Group>{children}</Group> : null}
    </View>
  );
}
