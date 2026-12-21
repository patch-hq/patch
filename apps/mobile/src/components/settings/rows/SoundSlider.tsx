// A slider drawn from plain views, for a number with a slider control and for a voice engine's
// sound controls.

import React from 'react';
import { PanResponder, Text, View, type LayoutChangeEvent } from 'react-native';
import type { SliderControl } from '@patch/wire/audio';
import { space, typography, useTheme } from '../../../lib/theme';
import { Muted } from '../ui';

/** A slider's value as Settings shows it: `0.7`, `0.95×`. */
function sliderText(c: SliderControl, n: number): string {
  if (n === c.min && c.minLabel !== undefined) return c.minLabel;
  return `${Math.round(n * 100) / 100}${c.suffix ?? ''}`;
}

/** Snap a raw value onto the control's steps and bounds. */
export function snap(c: SliderControl, raw: number): number {
  const stepped = Math.round((raw - c.min) / c.step) * c.step + c.min;
  return Math.round(Math.min(c.max, Math.max(c.min, stepped)) * 1000) / 1000;
}

/**
 * A slider drawn from plain views (no native module, so it ships over the
 * air). Drag or tap the track; an accessibility increment/decrement moves one
 * step. Writes once, when the finger lifts; the thumb holds the drafted value until the saved one arrives. Children ignore touches so `locationX` is always track-relative.
 */
export function SoundSlider({
  control,
  value,
  disabled,
  testID,
  onCommit,
}: {
  control: SliderControl;
  value: number;
  disabled: boolean;
  testID: string;
  onCommit: (n: number) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [width, setWidth] = React.useState(0);
  const [draft, setDraft] = React.useState<number | null>(null);
  const shown = draft ?? value;
  React.useEffect(() => setDraft(null), [value]);
  const at = (x: number): number =>
    snap(
      control,
      control.min + (Math.max(0, Math.min(width, x)) / (width || 1)) * (control.max - control.min),
    );
  const latest = React.useRef({ at, value, onCommit, disabled });
  latest.current = { at, value, onCommit, disabled };
  const responder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !latest.current.disabled,
        onMoveShouldSetPanResponder: () => !latest.current.disabled,
        onPanResponderGrant: (e) => setDraft(latest.current.at(e.nativeEvent.locationX)),
        onPanResponderMove: (e) => setDraft(latest.current.at(e.nativeEvent.locationX)),
        onPanResponderRelease: (e) => {
          const next = latest.current.at(e.nativeEvent.locationX);
          if (next === latest.current.value) {
            setDraft(null);
            return;
          }
          setDraft(next);
          latest.current.onCommit(next);
        },
        onPanResponderTerminate: () => setDraft(null),
      }),
    [],
  );
  const fraction = (shown - control.min) / (control.max - control.min);
  const step = (dir: 1 | -1): void => {
    const next = snap(control, value + dir * control.step);
    if (next !== value) onCommit(next);
  };
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View
          testID={testID}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={control.label}
          accessibilityValue={{ text: sliderText(control, shown) }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
          onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
          style={{ flex: 1, height: 28, justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}
          {...responder.panHandlers}
        >
          <View
            pointerEvents="none"
            style={{ height: 4, borderRadius: 2, backgroundColor: colors.divider }}
          />
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: 0,
              width: `${fraction * 100}%`,
              height: 4,
              borderRadius: 2,
              backgroundColor: colors.leaf,
            }}
          />
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: Math.max(0, fraction * width - 9),
              width: 18,
              height: 18,
              borderRadius: 9,
              backgroundColor: colors.leaf,
            }}
          />
        </View>
        <Text
          testID={`${testID}-value`}
          style={{ ...typography.body, color: colors.ink2, minWidth: 44, textAlign: 'right' }}
        >
          {sliderText(control, shown)}
        </Text>
      </View>
      {control.low || control.high ? (
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            marginRight: 44 + space.md,
          }}
        >
          <Muted>{control.low ?? ''}</Muted>
          <Muted>{control.high ?? ''}</Muted>
        </View>
      ) : null}
    </View>
  );
}
