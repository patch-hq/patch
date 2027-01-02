// Shared pieces of the call UI (spec/15 § Voice states): the ticking clock,
// the status dot, the call strip's status icon and the mic waveform.

import React from 'react';
import { Animated, Easing, View } from 'react-native';
import { Bot, Pause, Volume2, WifiOff } from 'lucide-react-native';
import type { CallStatusIcon } from '@patch/wire/call-bar';
import { useMicLevelStore } from '../stores/micLevelStore';
import { useTheme } from '../lib/theme';

/** A dot that pulses while the mic is live, and holds still otherwise. */
export function StatusDot({
  color,
  pulsing,
}: {
  color: string;
  pulsing: boolean;
}): React.ReactElement {
  const pulse = React.useRef(new Animated.Value(1)).current;
  React.useEffect(() => {
    if (!pulsing) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.3,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulsing, pulse]);
  return (
    <Animated.View
      testID="call-status-dot"
      accessibilityElementsHidden
      style={{
        width: 10,
        height: 10,
        borderRadius: 5,
        backgroundColor: color,
        opacity: pulse,
      }}
    />
  );
}

/** Opacity or scale that eases between 1 and `low` and back, for as long as `active`. */
function useBreath(active: boolean, low: number, ms: number, delayMs = 0): Animated.Value {
  const value = React.useRef(new Animated.Value(1)).current;
  React.useEffect(() => {
    if (!active) {
      value.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(delayMs),
        Animated.timing(value, { toValue: low, duration: ms / 2, useNativeDriver: true }),
        Animated.timing(value, { toValue: 1, duration: ms / 2, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, low, ms, delayMs, value]);
  return value;
}

const WAVE_DELAYS = [0, 220, 480, 100, 660];

function Bar({ delayMs, idle, color }: { delayMs: number; idle: boolean; color: string }) {
  const scale = useBreath(!idle, 0.3, 1100, delayMs);
  return (
    <Animated.View
      style={{
        width: 2.5,
        height: 16,
        borderRadius: 2,
        backgroundColor: color,
        transform: [{ scaleY: idle ? 0.22 : scale }],
      }}
    />
  );
}

function Breathing({ children }: { children: React.ReactNode }): React.ReactElement {
  return <Animated.View style={{ opacity: useBreath(true, 0.4, 1800) }}>{children}</Animated.View>;
}

const LABELS: Record<CallStatusIcon, string> = {
  listening: 'Listening',
  idle: 'Listening',
  working: 'Agent working',
  speaking: 'Speaking',
  paused: 'Paused',
  reconnecting: 'Reconnecting',
  lost: 'Connection lost',
};

/** A call being connected, in the status icon's place: a turning arc on a faint ring. */
export function ConnectingRing(): React.ReactElement {
  const colors = useTheme();
  const turn = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: 1000,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View
      accessibilityRole="progressbar"
      accessibilityLabel="Connecting"
      style={{
        width: 20,
        height: 20,
        marginHorizontal: 1,
        borderRadius: 10,
        borderWidth: 2,
        borderColor: colors.accentSoft,
        borderTopColor: colors.leaf,
        transform: [{ rotate }],
      }}
    />
  );
}

/** What the line is doing, as the call strip's leading icon. */
export function StatusIcon({ icon }: { icon: CallStatusIcon }): React.ReactElement {
  const colors = useTheme();
  const label = LABELS[icon];
  const box = { width: 22, height: 24, alignItems: 'center', justifyContent: 'center' } as const;
  if (icon === 'listening' || icon === 'idle') {
    return (
      <View
        accessibilityRole="image"
        accessibilityLabel={label}
        style={{ ...box, flexDirection: 'row', gap: 2 }}
      >
        {WAVE_DELAYS.map((d) => (
          <Bar
            key={d}
            delayMs={d}
            idle={icon === 'idle'}
            color={icon === 'idle' ? colors.inkFaint : colors.leafSoft}
          />
        ))}
      </View>
    );
  }
  const color = {
    working: colors.ink2,
    speaking: colors.leafSoft,
    paused: colors.inkFaint,
    reconnecting: colors.waiting,
    lost: colors.red,
  }[icon];
  const Icon = {
    working: Bot,
    speaking: Volume2,
    paused: Pause,
    reconnecting: WifiOff,
    lost: WifiOff,
  }[icon];
  const glyph = <Icon size={18} color={color} />;
  return (
    <View accessibilityRole="image" accessibilityLabel={label} style={box}>
      {icon === 'working' || icon === 'reconnecting' ? <Breathing>{glyph}</Breathing> : glyph}
    </View>
  );
}

const WAVE_BARS = 40;
const WAVE_TICK_MS = 80;

/** Heights 0..1 of a rolling window of the mic level; the newest enters on the right. */
export function Waveform({
  active,
  color,
}: {
  active: boolean;
  color: string;
}): React.ReactElement {
  const [bars, setBars] = React.useState<number[]>(() => new Array<number>(WAVE_BARS).fill(0));
  React.useEffect(() => {
    const t = setInterval(() => {
      const level = active ? useMicLevelStore.getState().level : 0;
      setBars((prev) => [...prev.slice(1), level]);
    }, WAVE_TICK_MS);
    return () => clearInterval(t);
  }, [active]);
  return (
    <View
      testID="call-wave"
      accessibilityLabel="Listening"
      style={{
        flex: 1,
        height: 22,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      {bars.map((v, i) => (
        <View
          key={i}
          style={{
            width: 2,
            height: 2 + Math.min(1, Math.max(0, v)) * 20,
            borderRadius: 1,
            backgroundColor: color,
          }}
        />
      ))}
    </View>
  );
}
