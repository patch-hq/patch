// The ⋯ menu (spec/15 ## Chats tab § Lifecycle menu): desktop's lifecycle row as five
// tiles under the header. Tapping one opens that screen; tapping outside closes.
// Each tile is as wide as its label and they share what is left, so `Automations`
// fits at full size on a 412dp phone, where five equal tiles would cut it; a
// label that still does not fit (a large font scale) shrinks rather than truncates.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { SECTION_VIEWS, VIEW_KINDS } from '@patch/wire';
import { LIFECYCLE_SCREENS } from '../../lib/lifecycleScreens';
import { fixed, radii, space, typography, useTheme } from '../../lib/theme';
import { HEADER_HEIGHT } from './ChatsHeader';

export function LifecycleMenu({ onClose }: { onClose: () => void }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <>
      <Pressable
        testID="lifecycle-scrim"
        accessibilityLabel="Close menu"
        onPress={onClose}
        style={{
          position: 'absolute',
          top: HEADER_HEIGHT,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: fixed.backdrop,
        }}
      />
      <View
        testID="lifecycle-menu"
        style={{
          position: 'absolute',
          top: HEADER_HEIGHT,
          left: space.md,
          right: space.md,
          flexDirection: 'row',
          gap: space.xs,
          padding: space.sm,
          backgroundColor: colors.bgElevated,
          borderColor: colors.divider,
          borderWidth: 1,
          borderRadius: radii.lg,
        }}
      >
        {VIEW_KINDS.map((kind) => {
          const { title } = SECTION_VIEWS[kind];
          const { icon: Icon } = LIFECYCLE_SCREENS[kind];
          return (
            <Pressable
              key={kind}
              testID={`lifecycle-tile-${kind}`}
              accessibilityRole="button"
              accessibilityLabel={title}
              onPress={() => {
                onClose();
                router.push(`/lifecycle/${kind}` as Href);
              }}
              style={{
                flexGrow: 1,
                flexShrink: 1,
                alignItems: 'center',
                justifyContent: 'center',
                gap: space.sm,
                paddingVertical: space.md,
                paddingHorizontal: space.xs,
                borderRadius: radii.radius,
                backgroundColor: colors.paperRaised,
              }}
            >
              <Icon size={22} color={colors.ink2} />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  ...typography.meta,
                  color: colors.ink3,
                  alignSelf: 'stretch',
                  textAlign: 'center',
                }}
              >
                {title}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}
