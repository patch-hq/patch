// The segmented control the Webhooks screens share: Jobs | Webhooks over the Jobs list, and
// Requests | Listening | Settings inside one webhook (design/message-queues, phone screens).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';

export function Seg<T extends string>({
  options,
  value,
  onChange,
  testID,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onChange(id: T): void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="tablist"
      style={{
        flexDirection: 'row',
        gap: 2,
        padding: 3,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        borderRadius: radii.radius,
        backgroundColor: colors.bgSoft,
      }}
    >
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable
            key={o.id}
            testID={`${testID}-${o.id}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.id)}
            style={{
              flex: 1,
              alignItems: 'center',
              paddingVertical: space.sm,
              borderRadius: radii.sm + 1,
              // In the dark scheme the raised fill is no lighter than the track, so the chosen
              // segment is also outlined.
              borderWidth: 1,
              borderColor: on ? colors.divider : 'transparent',
              backgroundColor: on ? colors.paperRaised : 'transparent',
            }}
          >
            <Text
              style={{
                fontFamily: on ? fonts.bodyMedium : fonts.body,
                fontSize: textMin + 1,
                color: on ? colors.ink : colors.ink3,
              }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
