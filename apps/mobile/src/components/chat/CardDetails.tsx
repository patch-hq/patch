// The values on a request's card (spec/14 § Requests): a label and a plain value each. A command, a message or a diff is
// in a box cut to five lines, with a button for the rest.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { labelText, type CardDetail } from '@patch/wire';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

/** How many lines of a boxed value show before `Show all`. */
const CUT = 5;
const BOXED = new Set<CardDetail['kind']>(['quote', 'command', 'diff']);

/** An argument's own name is code, so it cannot pass for one of Patch's words. */
function Label({ detail }: { detail: CardDetail }): React.ReactElement {
  const colors = useTheme();
  return detail.given ? (
    <Text
      style={{
        fontFamily: fonts.mono,
        fontSize: textMin,
        color: colors.ink2,
        backgroundColor: colors.lineSoft,
      }}
    >
      {detail.label}
    </Text>
  ) : (
    <>{labelText(detail)}</>
  );
}

function Boxed({ detail }: { detail: CardDetail }): React.ReactElement {
  const colors = useTheme();
  const [all, setAll] = React.useState(false);
  const lines = detail.value.split('\n');
  const text = {
    ...typography.meta,
    color: colors.ink,
    ...(detail.kind === 'quote' ? {} : { fontFamily: fonts.mono, lineHeight: 20 }),
  };
  const changed: Record<string, object> = {
    '+': { backgroundColor: colors.diffAdd, color: colors.diffAddInk },
    '-': { backgroundColor: colors.diffDel, color: colors.diffDelInk },
  };
  const shown = all ? lines : lines.slice(0, CUT);
  return (
    <View testID="card-quote-row" style={{ gap: space.xs }}>
      {detail.label === '' ? null : (
        <Text style={{ ...typography.meta, color: colors.ink3 }}>
          <Label detail={detail} />
        </Text>
      )}
      <View
        style={{
          padding: space.md,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: colors.bgSoft,
        }}
      >
        <Text testID="card-quote" style={text} {...(all ? {} : { numberOfLines: CUT })}>
          {detail.kind === 'diff'
            ? shown.map((line, i) => (
                <Text key={i} style={changed[line[0] ?? '']}>
                  {`${line}${i < shown.length - 1 ? '\n' : ''}`}
                </Text>
              ))
            : shown.join('\n')}
        </Text>
      </View>
      {!all && lines.length > CUT ? (
        <Pressable
          testID="card-quote-show-more"
          accessibilityRole="button"
          onPress={() => setAll(true)}
          style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}
        >
          <Text
            style={{ ...typography.meta, color: colors.ink2 }}
          >{`Show all ${lines.length} lines`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function CardDetails({ details }: { details: readonly CardDetail[] }): React.ReactElement {
  const colors = useTheme();
  const [labelWidth, setLabelWidth] = React.useState(0);
  return (
    <View style={{ gap: space.sm }}>
      {details.map((detail, i) =>
        BOXED.has(detail.kind) ? (
          <Boxed key={i} detail={detail} />
        ) : (
          <View key={i} style={{ flexDirection: 'row', gap: space.md }}>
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
              <Label detail={detail} />
            </Text>
            <Text style={{ ...typography.meta, color: colors.ink, flex: 1 }}>{detail.value}</Text>
          </View>
        ),
      )}
    </View>
  );
}
