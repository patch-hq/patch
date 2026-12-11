import React from 'react';
import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { count } from '@patch/wire';
import { useTheme } from '../lib/theme';
import { useNow } from '../lib/useNow';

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
export function QuestionCountdown({
  expiry,
}: {
  expiry: { at: number; windowMs: number; paused?: boolean };
}): React.JSX.Element {
  const colors = useTheme();
  const now = useNow();
  // Paused: the user is in the chat, so the clock is held at a full window.
  const remainingMs = expiry.paused ? expiry.windowMs : Math.max(0, expiry.at - now);

  // A window of zero (a malformed deadline) would be 0/0 — NaN in the dash offset.
  const fraction =
    expiry.windowMs > 0 ? Math.min(1, Math.max(0, remainingMs / expiry.windowMs)) : 0;
  // Rounded UP so the last whole second on screen is a second the user still
  // has: `floor` would show 0 for the final 999ms of a window not yet run out.
  const secondsLeft = Math.ceil(remainingMs / 1000);
  const expired = remainingMs === 0;

  return (
    <View
      testID="question-countdown"
      accessibilityLabel={
        expiry.paused
          ? `timer paused while you are in this chat, ${Math.round(expiry.windowMs / 1000)} seconds to answer once you leave`
          : expired
            ? 'question expired'
            : `${count(secondsLeft, 'second')} left to answer`
      }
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
          stroke={expired ? colors.divider : colors.amber}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - fraction)}
        />
      </Svg>
    </View>
  );
}
