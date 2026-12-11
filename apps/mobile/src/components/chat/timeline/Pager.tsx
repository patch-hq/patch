import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { typography, useTheme } from '../../../lib/theme';

const HIT = 28;

/** "‹ 2 of 3 ›": the one pager the attempts of a turn and the tracks of a fork share. */
export function Pager({
  index,
  count,
  noun,
  onPage,
  testID,
}: {
  index: number;
  count: number;
  /** What is paged, for the buttons' accessible names ("attempt", "track"). */
  noun: string;
  onPage: (index: number) => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  const button = (to: number, Icon: typeof ChevronLeft, label: string): React.ReactElement => {
    const off = to < 0 || to >= count;
    return (
      <Pressable
        testID={`${testID}-${label}`}
        accessibilityRole="button"
        accessibilityLabel={`${label} ${noun}`}
        disabled={off}
        onPress={() => onPage(to)}
        style={{
          width: HIT,
          height: HIT,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: off ? 0.35 : 1,
        }}
      >
        <Icon size={16} color={colors.ink3} />
      </Pressable>
    );
  };
  return (
    <View
      testID={testID}
      style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end' }}
    >
      {button(index - 1, ChevronLeft, 'previous')}
      <Text style={{ ...typography.meta, color: colors.ink3 }}>{`${index + 1} of ${count}`}</Text>
      {button(index + 1, ChevronRight, 'next')}
    </View>
  );
}
