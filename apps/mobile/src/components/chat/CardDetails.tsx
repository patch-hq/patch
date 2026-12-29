// The values on an approval's card, in a box that scrolls. A long quote scrolls inside it. One arrow shows at a
// time, beside the text, wherever `cardArrow` says there is more to read.

import React from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import {
  CARD_ARROW_SIZE,
  cardArrow,
  useHeldApproval,
  useShownText,
  type CardQuote,
  type ShownText,
} from '@patch/client';
import { labelText, type CardDetail } from '@patch/wire';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { ScrollArrow, useScrollArea } from '../ui/ScrollArrow';

interface QuoteState extends CardQuote {
  scrolls: boolean;
}

/** Kept clear of text for the arrow. */
const GUTTER = CARD_ARROW_SIZE + space.sm;
const EDGE = space.md + 2;
/** The title and the answers, on screen with the values. */
const REST_OF_CARD = 280;
/** The chat's header, its message box and the system bars. */
const REST_OF_SCREEN = 180;
/**
 * How tall the transcript is; null where none is drawn. Values that filled it could not be scrolled up to their top:
 * Android carries a swipe that starts on them into the inverted list the wrong way round.
 */
export const TranscriptRoom = React.createContext<number | null>(null);
const QUOTED = new Set<CardDetail['kind']>(['quote', 'command', 'diff']);

/** An argument's own name is code, so it cannot pass for one of Patch's words. */
function ArgumentName({ name }: { name: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      style={{
        fontFamily: fonts.mono,
        fontSize: textMin,
        color: colors.ink2,
        backgroundColor: colors.lineSoft,
      }}
    >
      {name}
    </Text>
  );
}

/** A scroll area of a card, whose approval waits until the end of it has been on screen with all of it `drawn`. */
function useReadArea(drawn: boolean): ReturnType<typeof useScrollArea> {
  const [read, setRead] = React.useState(false);
  const area = useScrollArea(() => {
    if (drawn) setRead(true);
  });
  useHeldApproval(area.more && !read);
  return area;
}

function QuotedText({
  kind,
  shown: { text, more, showMore },
}: {
  kind: CardDetail['kind'];
  shown: ShownText;
}): React.ReactElement {
  const colors = useTheme();
  const words = { ...typography.meta, color: colors.ink };
  const code = { fontFamily: fonts.mono, fontSize: textMin, lineHeight: 20, color: colors.ink };
  const changed: Record<string, object> = {
    '+': { backgroundColor: colors.diffAdd, color: colors.diffAddInk },
    '-': { backgroundColor: colors.diffDel, color: colors.diffDelInk },
  };
  return (
    <>
      {kind === 'diff' ? (
        text.split('\n').map((line, i) => (
          <Text key={i} style={{ ...code, ...changed[line[0] ?? ''] }}>
            {line}
          </Text>
        ))
      ) : (
        <Text style={kind === 'command' ? code : words}>{text}</Text>
      )}
      {more === null ? null : (
        <Pressable
          testID="card-quote-show-more"
          accessibilityRole="button"
          onPress={showMore}
          style={{
            alignSelf: 'flex-start',
            marginTop: space.sm,
            paddingHorizontal: space.md,
            paddingVertical: space.sm,
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.sm,
          }}
        >
          <Text style={words}>{more}</Text>
        </Pressable>
      )}
    </>
  );
}

function Quote({
  detail,
  index,
  gutter,
  arrow,
  onChange,
}: {
  detail: CardDetail;
  index: number;
  gutter: number;
  arrow: boolean;
  onChange: (index: number, change: Partial<QuoteState>) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { height } = useWindowDimensions();
  const shown = useShownText(detail.value, detail.kind === 'diff');
  const { props, scrolls, more, down } = useReadArea(shown.more === null);
  React.useEffect(() => onChange(index, { scrolls, more }), [onChange, index, scrolls, more]);
  return (
    <View
      testID="card-quote-row"
      style={{ gap: space.xs }}
      onLayout={({ nativeEvent: { layout } }) =>
        onChange(index, { start: layout.y, end: layout.y + layout.height })
      }
    >
      <Text style={{ ...typography.meta, color: colors.ink3, paddingRight: gutter }}>
        {detail.given ? <ArgumentName name={detail.label} /> : detail.label}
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
            testID="card-quote"
            accessibilityLabel={labelText(detail)}
            style={{ maxHeight: height * 0.25 }}
          >
            <View style={{ padding: space.md }}>
              <QuotedText kind={detail.kind} shown={shown} />
            </View>
          </ScrollView>
        </View>
        <View style={{ width: gutter, alignItems: 'flex-end', justifyContent: 'flex-end' }}>
          {arrow ? (
            <ScrollArrow
              label={`Scroll ${labelText(detail).toLowerCase()}`}
              testID="card-quote-more"
              onPress={down}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function CardDetails({ details }: { details: readonly CardDetail[] }): React.ReactElement {
  const { width } = useWindowDimensions();
  // A turned phone is measured again.
  return <Details key={width} details={details} />;
}

function Details({ details }: { details: readonly CardDetail[] }): React.ReactElement {
  const colors = useTheme();
  const { height: screen } = useWindowDimensions();
  const room = React.useContext(TranscriptRoom) ?? screen - REST_OF_SCREEN;
  const most = Math.min(screen * 0.42, room - REST_OF_CARD);
  const { props, scrolls, more, top, height, to, down } = useReadArea(true);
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
        testID="card-details"
        accessibilityLabel="Details"
        style={{ maxHeight: Math.max(96, most) }}
      >
        <View style={{ paddingHorizontal: EDGE, gap: space.xs }}>
          {details.map((detail, i) =>
            QUOTED.has(detail.kind) ? (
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
                  testID="card-label"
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
                  {detail.given ? <ArgumentName name={detail.label} /> : detail.label}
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
            <ScrollArrow label="Scroll details" testID="card-details-more" onPress={down} />
          ) : null}
        </View>
      ) : null}
      {arrow?.at === 'up' ? (
        <View style={{ position: 'absolute', top: space.xs, right: EDGE }}>
          <ScrollArrow
            up
            label={`Scroll up to ${labelText(details[arrow.index]!).toLowerCase()}`}
            testID="card-details-back"
            onPress={() => to(arrow.to)}
          />
        </View>
      ) : null}
    </View>
  );
}
