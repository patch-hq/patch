import React from 'react';
import {
  Pressable,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { CARD_ARROW_SIZE } from '@patch/client';
import { radii, space, useTheme } from '../../lib/theme';

/** Follows the ScrollView given `props`: what part of it shows, whether it scrolls, and whether there is more below. */
export function useScrollArea() {
  const view = React.useRef<ScrollViewInstance>(null);
  const [content, setContent] = React.useState(0);
  const [height, setHeight] = React.useState(0);
  const [top, setTop] = React.useState(0);
  const to = (y: number): void => view.current?.scrollTo({ y, animated: true });
  return {
    top,
    height,
    scrolls: height > 0 && content - height > 1,
    more: height > 0 && content - height - top > 1,
    to,
    down: () => to(top + height * 0.8),
    props: {
      ref: view,
      nestedScrollEnabled: true,
      persistentScrollbar: true,
      scrollEventThrottle: 32,
      onContentSizeChange: (_: number, h: number) => setContent(h),
      onLayout: (e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height),
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) =>
        setTop(e.nativeEvent.contentOffset.y),
    },
  };
}

export function ScrollArrow({
  up = false,
  label,
  testID,
  onPress,
}: {
  up?: boolean;
  label: string;
  testID: string;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const Icon = up ? ChevronUp : ChevronDown;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={space.sm}
      onPress={onPress}
      style={{
        width: CARD_ARROW_SIZE,
        height: CARD_ARROW_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.pill,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
      }}
    >
      <Icon size={18} color={colors.ink} />
    </Pressable>
  );
}
