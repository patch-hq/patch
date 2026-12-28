// The values on a sensitive action's card, in a box that scrolls. A long quote scrolls inside it. One arrow shows at a
// time, beside the text, wherever `cardArrow` says there is more to read.

import React from 'react';
import { ScrollView, Text, useWindowDimensions, View } from 'react-native';
import type { Detail } from '@patch/wire';
import { CARD_ARROW_SIZE, cardArrow, type CardQuote } from '@patch/client';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { ScrollArrow, useScrollArea } from '../ui/ScrollArrow';

interface QuoteState extends CardQuote {
  scrolls: boolean;
}

/** Kept clear of text for the arrow. */
const GUTTER = CARD_ARROW_SIZE + space.sm;
const EDGE = space.md + 2;

function Quote({
  detail,
  index,
  gutter,
  arrow,
  onChange,
}: {
  detail: Detail;
  index: number;
  gutter: number;
  arrow: boolean;
  onChange: (index: number, change: Partial<QuoteState>) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { height } = useWindowDimensions();
  const { props, scrolls, more, down } = useScrollArea();
  React.useEffect(() => onChange(index, { scrolls, more }), [onChange, index, scrolls, more]);
  return (
    <View
      testID="sensitive-quote-row"
      style={{ gap: space.xs }}
      onLayout={({ nativeEvent: { layout } }) =>
        onChange(index, { start: layout.y, end: layout.y + layout.height })
      }
    >
      <Text style={{ ...typography.meta, color: colors.ink3, paddingRight: gutter }}>
        {detail.label}
      </Text>
      <View style={{ flexDirection: 'row' }}>
        <View
          style={{
            flex: 1,
            overflow: 'hidden',
            borderRadius: radii.radius,
            borderWidth: 1,
            borderColor: colors.divider,
            backgroundColor: colors.bgSoft,
          }}
        >
          <ScrollView
            {...props}
            testID="sensitive-quote"
            accessibilityLabel={detail.label}
            style={{ maxHeight: height * 0.25 }}
          >
            <View style={{ padding: space.md }}>
              <Text style={{ ...typography.meta, color: colors.ink }}>{detail.value}</Text>
            </View>
          </ScrollView>
        </View>
        <View style={{ width: gutter, alignItems: 'flex-end', justifyContent: 'flex-end' }}>
          {arrow ? (
            <ScrollArrow
              label={`Scroll ${detail.label.toLowerCase()}`}
              testID="sensitive-quote-more"
              onPress={down}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function SensitiveDetails({
  details,
  maxHeight,
}: {
  details: readonly Detail[];
  maxHeight: number;
}): React.ReactElement {
  const colors = useTheme();
  const { props, scrolls, more, top, height, to, down } = useScrollArea();
  const [labelWidth, setLabelWidth] = React.useState(0);
  const [quotes, setQuotes] = React.useState<ReadonlyMap<number, QuoteState>>(new Map());
  const changeQuote = React.useCallback((index: number, change: Partial<QuoteState>): void => {
    setQuotes((held) => {
      const before = held.get(index) ?? { start: 0, end: 0, scrolls: false, more: false };
      return new Map(held).set(index, { ...before, ...change });
    });
  }, []);
  const gutter = scrolls || [...quotes.values()].some((q) => q.scrolls) ? GUTTER : 0;
  const arrow = cardArrow({ top, height, more }, quotes);
  return (
    <View>
      <ScrollView
        {...props}
        testID="sensitive-details"
        accessibilityLabel="Details"
        style={{ maxHeight }}
      >
        <View style={{ paddingHorizontal: EDGE, gap: space.xs }}>
          {details.map((detail, i) =>
            detail.kind === 'quote' ? (
              <Quote
                key={i}
                detail={detail}
                index={i}
                gutter={gutter}
                arrow={arrow?.at === 'quote' && arrow.index === i}
                onChange={changeQuote}
              />
            ) : (
              <View
                key={i}
                style={{
                  flexDirection: 'row',
                  gap: space.md,
                  overflow: 'hidden',
                  paddingRight: gutter,
                }}
              >
                <Text
                  testID="sensitive-label"
                  style={{
                    ...typography.meta,
                    color: colors.ink3,
                    minWidth: labelWidth,
                    maxWidth: '40%',
                  }}
                  onLayout={({ nativeEvent: { layout } }) =>
                    setLabelWidth((widest) => Math.max(widest, layout.width))
                  }
                >
                  {detail.label}
                </Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ ...typography.meta, color: colors.ink }}>{detail.value}</Text>
                </View>
              </View>
            ),
          )}
        </View>
      </ScrollView>
      {more ? (
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: 'flex-end',
            paddingRight: EDGE,
            paddingBottom: space.xs,
            borderBottomWidth: 1,
            borderColor: colors.divider,
          }}
        >
          {arrow?.at === 'down' ? (
            <ScrollArrow label="Scroll details" testID="sensitive-details-more" onPress={down} />
          ) : null}
        </View>
      ) : null}
      {arrow?.at === 'up' ? (
        <View style={{ position: 'absolute', top: space.xs, right: EDGE }}>
          <ScrollArrow
            up
            label={`Scroll up to ${details[arrow.index]!.label.toLowerCase()}`}
            testID="sensitive-details-back"
            onPress={() => to(arrow.to)}
          />
        </View>
      ) : null}
    </View>
  );
}
