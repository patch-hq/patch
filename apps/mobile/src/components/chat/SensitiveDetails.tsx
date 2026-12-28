// The values on a sensitive action's card, in a box that scrolls. A long quote scrolls inside it. One down arrow shows
// at a time: that of a quote with more to read whose end is on screen, or else the box's own while it has more.

import React from 'react';
import { ScrollView, Text, useWindowDimensions, View } from 'react-native';
import type { Detail } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { DOWN_ARROW_SIZE, DownArrow, useScrollDown } from '../ui/ScrollDown';

interface QuoteState {
  /** Where the quote ends, down the details. */
  bottom: number;
  scrolls: boolean;
  more: boolean;
}

/** Kept clear of text for the arrow. */
const GUTTER = DOWN_ARROW_SIZE + space.sm;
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
  const { props, scrolls, more, down } = useScrollDown();
  React.useEffect(() => onChange(index, { scrolls, more }), [onChange, index, scrolls, more]);
  return (
    <View
      testID="sensitive-quote-row"
      style={{ gap: space.xs }}
      onLayout={({ nativeEvent: { layout } }) =>
        onChange(index, { bottom: layout.y + layout.height })
      }
    >
      <Text style={{ ...typography.meta, color: colors.ink3 }}>{detail.label}</Text>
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
            <DownArrow label={detail.label} testID="sensitive-quote-more" onPress={down} />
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
  const { props, scrolls, more, top, height, down } = useScrollDown();
  const [labelWidth, setLabelWidth] = React.useState(0);
  const [quotes, setQuotes] = React.useState<Record<number, QuoteState>>({});
  const changeQuote = React.useCallback((index: number, change: Partial<QuoteState>): void => {
    setQuotes((held) => ({
      ...held,
      [index]: { ...(held[index] ?? { bottom: 0, scrolls: false, more: false }), ...change },
    }));
  }, []);
  const gutter = scrolls || Object.values(quotes).some((q) => q.scrolls) ? GUTTER : 0;
  const reading = details.findIndex((_, i) => {
    const q = quotes[i];
    return q?.more && q.bottom - DOWN_ARROW_SIZE >= top && q.bottom <= top + height + 1;
  });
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
                arrow={i === reading}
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
          {reading === -1 ? (
            <DownArrow label="Details" testID="sensitive-details-more" onPress={down} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
