import React from 'react';
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native';
import {
  COMPOSER_MIN_HEIGHT,
  DICTATION_FADE_BANDS,
  DICTATION_FADE_BAND_HEIGHT,
} from '../../lib/composerHeight';
import { space, useTheme } from '../../lib/theme';
import { useFollowEnd } from '../../lib/followEnd';
import { FIELD_TEXT } from './metrics';

/**
 * The committed draft in normal ink plus the in-progress transcript in grey
 * italics, laid out in flow so it sizes the box; the transparent input sits
 * over it and keeps the caret and editing. Past the height cap it follows the
 * newest words to the bottom, until the user scrolls up.
 */
export function DictationMirror({
  before,
  after,
  partial,
  maxHeight,
  padLeft,
  padRight,
}: {
  before: string;
  after: string;
  partial: string;
  maxHeight: number;
  padLeft: number;
  padRight: number;
}): React.ReactElement {
  const colors = useTheme();
  const scrollRef = React.useRef<ScrollViewInstance>(null);
  const stickRef = React.useRef(true);
  const heightRef = React.useRef(0);
  const draggingRef = React.useRef(false);
  const follow = useFollowEnd(scrollRef);
  // Older words fade out at the top once the text outgrows the box.
  const [overflows, setOverflows] = React.useState(false);
  // The interim words are drawn where the final ones will land.
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  return (
    <>
      <ScrollView
        testID="dictation-mirror-scroll"
        ref={scrollRef}
        style={{ minHeight: COMPOSER_MIN_HEIGHT, maxHeight }}
        nestedScrollEnabled
        // Only the person's own scroll decides whether to follow: Android also
        // reports scrolls when the text grows, and those must not stop it.
        onScroll={(e) => {
          if (!draggingRef.current) return;
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          stickRef.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24;
        }}
        onScrollBeginDrag={() => {
          draggingRef.current = true;
        }}
        onScrollEndDrag={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          stickRef.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24;
        }}
        onMomentumScrollEnd={(e) => {
          draggingRef.current = false;
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          stickRef.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24;
        }}
        scrollEventThrottle={32}
        onLayout={(e) => {
          heightRef.current = e.nativeEvent.layout.height;
          if (stickRef.current) follow();
        }}
        onContentSizeChange={(_w, h) => {
          setOverflows(h > heightRef.current + 1);
          if (stickRef.current) follow();
        }}
      >
        <View style={{ minHeight: COMPOSER_MIN_HEIGHT, justifyContent: 'flex-end' }}>
          <Text
            testID="dictation-preview"
            style={{
              paddingLeft: padLeft + 1,
              paddingRight: padRight + 1,
              paddingVertical: space.sm + 1,
              ...FIELD_TEXT,
            }}
          >
            <Text style={{ color: colors.ink }}>{before}</Text>
            {lead}
            <Text testID="dictation-live-words" style={{ color: colors.ink3, fontStyle: 'italic' }}>
              {partial}
            </Text>
            {trail}
            <Text style={{ color: colors.ink }}>{after}</Text>
          </Text>
        </View>
      </ScrollView>
      {overflows ? (
        <View
          testID="dictation-fade"
          pointerEvents="none"
          style={{ position: 'absolute', left: 1, right: 1, top: 1 }}
        >
          {DICTATION_FADE_BANDS.map((opacity) => (
            <View
              key={opacity}
              style={{
                height: DICTATION_FADE_BAND_HEIGHT,
                backgroundColor: colors.paperRaised,
                opacity,
              }}
            />
          ))}
        </View>
      ) : null}
    </>
  );
}
