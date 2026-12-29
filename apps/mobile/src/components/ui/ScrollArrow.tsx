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

interface Area {
  content: number;
  height: number;
  top: number;
  /** The furthest down that has been on screen, with everything drawn. */
  seen: number;
}
const below = ({ content, height, top }: Area): boolean => height > 0 && content - height - top > 1;

/**
 * Follows the ScrollView given `props`: what part of it shows, whether it scrolls, whether there is more below, and
 * whether all that it holds now has been on screen since it was `drawn` in full.
 */
export function useScrollArea(drawn: boolean) {
  const view = React.useRef<ScrollViewInstance>(null);
  const at = React.useRef<Area>({ content: 0, height: 0, top: 0, seen: 0 });
  const [area, setArea] = React.useState(at.current);
  const { content, height, top, seen } = area;
  const moved = (change: Partial<Area>): void => {
    const next = { ...at.current, ...change };
    if (drawn && next.height > 0) next.seen = Math.max(next.seen, next.top + next.height);
    at.current = next;
    setArea(next);
  };
  const to = (y: number): void => view.current?.scrollTo({ y, animated: true });
  return {
    top,
    height,
    scrolls: height > 0 && content - height > 1,
    more: below(area),
    read: content > 0 && height > 0 && content - seen <= 1,
    to,
    down: () => to(top + height * 0.8),
    props: {
      ref: view,
      nestedScrollEnabled: true,
      persistentScrollbar: true,
      scrollEventThrottle: 32,
      onContentSizeChange: (_: number, h: number) => moved({ content: h }),
      onLayout: (e: LayoutChangeEvent) => moved({ height: e.nativeEvent.layout.height }),
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) =>
        moved({ top: e.nativeEvent.contentOffset.y }),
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
