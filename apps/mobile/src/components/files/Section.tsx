// A titled card of rows on the Files top level and its sheets.

import React from 'react';
import { View } from 'react-native';
import { SectionHeader } from '../ui/SectionHeader';
import { Group } from '../ui/Group';
import { space } from '../../lib/theme';

export function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <View style={{ marginTop: space.lg }}>
      <SectionHeader title={title} />
      <Group>{children}</Group>
    </View>
  );
}
