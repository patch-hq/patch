import React from 'react';
import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useTheme } from '../lib/theme';
import { useQuestionCountdown, type QuestionExpiry } from '@patch/client';

/** The ring's geometry, in the SVG's own user units. */
const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * The question's remaining time, as a ring that empties (spec/14 § Main chat
 * panel — Question prompts; ported from `packages/web/src/components/
 * QuestionCard.tsx`'s `QuestionCountdown`, same geometry and semantics).
 *
 * Counts down to the HOST's absolute deadline (`expiry.at`), not to a clock
 * started on mount — a chat opened partway through the window draws a ring
 * already partly gone rather than a fresh full one. Reaching zero does not
 * resolve the card; only the host does that, so the ring just stops.
 */
export function QuestionCountdown({ expiry }: { expiry: QuestionExpiry }): React.JSX.Element {
  const colors = useTheme();
  const { fraction, expired, label } = useQuestionCountdown(expiry);

  return (
    <View
      testID="question-countdown"
      accessibilityLabel={label}
      style={{
        position: 'absolute',
        top: 10,
        right: 10,
        width: 24,
        height: 24,
      }}
    >
      <Svg width={24} height={24} viewBox="0 0 24 24" style={{ transform: [{ rotate: '-90deg' }] }}>
        <Circle
          testID="question-countdown-track"
          cx={12}
          cy={12}
          r={RING_RADIUS}
          fill="none"
          stroke={colors.divider}
          strokeWidth={3}
        />
        <Circle
          testID="question-countdown-fill"
          cx={12}
          cy={12}
          r={RING_RADIUS}
          fill="none"
          stroke={expired ? colors.divider : colors.waiting}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - fraction)}
        />
      </Svg>
    </View>
  );
}
