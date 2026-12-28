import React from 'react';
import { Pressable, ScrollView, View, type ScrollViewInstance } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { radii, space, useTheme } from '../../lib/theme';

/** A box that scrolls once its content passes `maxHeight`, and says so while there is more below: a line and a down arrow. */
export function ScrollBox({
  maxHeight,
  label,
  testID,
  children,
}: {
  maxHeight: number;
  label: string;
  testID?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const view = React.useRef<ScrollViewInstance>(null);
  const [content, setContent] = React.useState(0);
  const [box, setBox] = React.useState(0);
  const [top, setTop] = React.useState(0);
  const more = box > 0 && content - box - top > 1;
  return (
    <View>
      <ScrollView
        ref={view}
        testID={testID}
        accessibilityLabel={label}
        style={{ maxHeight }}
        nestedScrollEnabled
        persistentScrollbar
        scrollEventThrottle={32}
        onContentSizeChange={(_, h) => setContent(h)}
        onLayout={(e) => setBox(e.nativeEvent.layout.height)}
        onScroll={(e) => setTop(e.nativeEvent.contentOffset.y)}
      >
        {children}
      </ScrollView>
      {more ? (
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: 'center',
            borderBottomWidth: 1,
            borderColor: colors.divider,
          }}
        >
          <Pressable
            testID={testID ? `${testID}-more` : undefined}
            accessibilityRole="button"
            accessibilityLabel={`Scroll ${label.toLowerCase()}`}
            hitSlop={space.sm}
            onPress={() => view.current?.scrollTo({ y: top + box * 0.8, animated: true })}
            style={{
              width: 32,
              height: 32,
              marginBottom: space.xs,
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
        </View>
      ) : null}
    </View>
  );
}
