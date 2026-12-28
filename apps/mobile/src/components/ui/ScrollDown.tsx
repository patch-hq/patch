import React from 'react';
import {
  Pressable,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { radii, space, useTheme } from '../../lib/theme';

export const DOWN_ARROW_SIZE = 32;

/** Follows the ScrollView given `props`: what part of it shows, whether it scrolls, and whether there is more below. */
export function useScrollDown() {
  const view = React.useRef<ScrollViewInstance>(null);
  const [content, setContent] = React.useState(0);
  const [height, setHeight] = React.useState(0);
  const [top, setTop] = React.useState(0);
  return {
    top,
    height,
    scrolls: height > 0 && content - height > 1,
    more: height > 0 && content - height - top > 1,
    down: () => view.current?.scrollTo({ y: top + height * 0.8, animated: true }),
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

export function DownArrow({
  label,
  testID,
  onPress,
}: {
  label: string;
  testID: string;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Scroll ${label.toLowerCase()}`}
      hitSlop={space.sm}
      onPress={onPress}
      style={{
        width: DOWN_ARROW_SIZE,
        height: DOWN_ARROW_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.pill,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
      }}
    >
      <ChevronDown size={18} color={colors.ink} />
    </Pressable>
  );
}
