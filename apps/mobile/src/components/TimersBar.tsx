// TimersBar — the timers and alarms Patch is keeping, pinned under the top of
// every screen (spec/16 § Timers and alarms). Each counts down against the
// clock from `endsAt`. The sound of one going off is the phone's own
// notification (the server pushes it), so this only shows state and stops it.

import React, { useEffect, useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Pause, Play, X } from 'lucide-react-native';
import type { Timer } from '@patch/wire';
import { useTimersStore } from '../stores/timersStore';
import { space, textMin, useTheme } from '../lib/theme';

export function clockLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${String(h)}:${two(m)}:${two(s)}` : `${String(m)}:${two(s)}`;
}

function TimerRow({ timer, now }: { timer: Timer; now: number }): ReactElement {
  const colors = useTheme();
  const act = useTimersStore((s) => s.act);
  const ringing = timer.state === 'ringing';
  const paused = timer.state === 'paused';
  const name = timer.label !== '' ? timer.label : timer.kind === 'alarm' ? 'Alarm' : 'Timer';
  const left = paused ? timer.leftMs! : timer.endsAt - now;
  const tint = ringing ? colors.amber : colors.ink2;
  return (
    <View
      testID="timer-row"
      accessibilityState={{ busy: timer.state === 'running' }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
    >
      <Text style={{ color: tint, fontSize: textMin }}>{name}</Text>
      <Text testID="timer-left" style={{ color: tint, fontSize: textMin }}>
        {ringing ? 'Done' : clockLeft(left)}
      </Text>
      {!ringing && timer.kind === 'timer' && (
        <Pressable
          testID={paused ? 'timer-resume' : 'timer-pause'}
          accessibilityLabel={paused ? `Resume ${name}` : `Pause ${name}`}
          hitSlop={8}
          onPress={() => void act({ action: 'update', timer: timer.id, paused: !paused })}
        >
          {paused ? <Play size={16} color={tint} /> : <Pause size={16} color={tint} />}
        </Pressable>
      )}
      <Pressable
        testID="timer-cancel"
        accessibilityLabel={ringing ? `Stop ${name}` : `Cancel ${name}`}
        hitSlop={8}
        onPress={() => void act({ action: 'cancel', timer: timer.id })}
      >
        {ringing ? (
          <Text style={{ color: tint, fontSize: textMin }}>Stop</Text>
        ) : (
          <X size={16} color={tint} />
        )}
      </Pressable>
    </View>
  );
}

export function TimersBar(): ReactElement | null {
  const colors = useTheme();
  const timers = useTimersStore((s) => s.timers);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (timers.length === 0) return;
    setNow(Date.now());
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [timers.length]);
  if (timers.length === 0) return null;
  return (
    <View
      testID="timers-bar"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: space.md,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        borderBottomWidth: 1,
        borderBottomColor: colors.lineSoft,
      }}
    >
      {timers.map((t) => (
        <TimerRow key={t.id} timer={t} now={now} />
      ))}
    </View>
  );
}
