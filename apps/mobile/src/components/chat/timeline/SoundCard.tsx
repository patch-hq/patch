import React from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import { Pause, Play, RotateCw } from 'lucide-react-native';
import { formatElapsed } from '../../../lib/callStatus';
import { useSoundFile, type Sound } from '../../../lib/soundFile';
import { fonts, radii, space, TAP_TARGET, typography, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Spinner } from '../../ui/Spinner';

const LINE_HEIGHT = 24;
const TRACK_HEIGHT = 4;
const KNOB = 14;
const ICON = 20;
const NUDGE_SECONDS = 10;

const clamp = (n: number, max: number): number => Math.min(Math.max(n, 0), max);
const clock = (seconds: number): string => formatElapsed(seconds * 1000);

/** How far through a sound is: drag or tap to move. */
function Progress({ sound }: { sound: Sound }): React.ReactElement {
  const colors = useTheme();
  const seek = useSoundFile((s) => s.seek);
  const [width, setWidth] = React.useState(0);
  const [dragged, setDragged] = React.useState<number | null>(null);
  const { length } = sound;
  const at = dragged ?? sound.at;
  const done = `${clamp(at / length, 1) * 100}%` as const;
  const secondsUnder = (e: GestureResponderEvent): number =>
    clamp(e.nativeEvent.locationX / width, 1) * length;
  const follow = (e: GestureResponderEvent): void => setDragged(secondsUnder(e));
  return (
    <>
      <View
        testID="sound-progress"
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Position"
        accessibilityValue={{ text: `${clock(at)} of ${clock(length)}` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) =>
          seek(
            clamp(
              at + (e.nativeEvent.actionName === 'increment' ? NUDGE_SECONDS : -NUDGE_SECONDS),
              length,
            ),
          )
        }
        hitSlop={{ top: space.md, bottom: space.md }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={follow}
        onResponderMove={follow}
        onResponderRelease={(e) => {
          setDragged(null);
          seek(secondsUnder(e));
        }}
        onResponderTerminate={() => setDragged(null)}
        style={{ flex: 1, height: LINE_HEIGHT, justifyContent: 'center' }}
      >
        <View pointerEvents="none">
          <Track />
          <View
            style={{
              position: 'absolute',
              width: done,
              height: TRACK_HEIGHT,
              borderRadius: radii.pill,
              backgroundColor: colors.leaf,
            }}
          />
          <View
            style={{
              position: 'absolute',
              left: done,
              top: (TRACK_HEIGHT - KNOB) / 2,
              marginLeft: -KNOB / 2,
              width: KNOB,
              height: KNOB,
              borderRadius: radii.pill,
              backgroundColor: colors.leaf,
            }}
          />
        </View>
      </View>
      <Text
        testID="sound-time"
        style={{ ...typography.meta, color: colors.ink3, fontVariant: ['tabular-nums'] }}
      >
        {clock(at)} / {clock(length)}
      </Text>
    </>
  );
}

function Track(): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{ height: TRACK_HEIGHT, borderRadius: radii.pill, backgroundColor: colors.divider }}
    />
  );
}

function SoundLine({ sound }: { sound: Sound | null }): React.ReactElement {
  const colors = useTheme();
  if (sound?.phase === 'failed') {
    return (
      <Text testID="sound-error" style={{ ...typography.meta, color: colors.red }}>
        Couldn’t play this file
      </Text>
    );
  }
  if (sound === null || sound.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        <Track />
      </View>
    );
  }
  return <Progress sound={sound} />;
}

/** A sound file an agent showed, played where it stands. */
export function SoundCard({ url, name }: { url: string; name: string }): React.ReactElement {
  const colors = useTheme();
  const sound = useSoundFile((s) => (s.sound?.url === url ? s.sound : null));
  const { start, pause, resume, stop } = useSoundFile.getState();
  const icon = { size: ICON, color: colors.leaf };
  const button = {
    ready: {
      label: 'Play',
      press: () => start(url, name),
      face: <Play {...icon} fill={colors.leaf} />,
    },
    loading: { label: 'Stop loading', press: stop, face: <Spinner {...icon} /> },
    playing: { label: 'Pause', press: pause, face: <Pause {...icon} fill={colors.leaf} /> },
    paused: { label: 'Play', press: resume, face: <Play {...icon} fill={colors.leaf} /> },
    failed: {
      label: 'Try again to play',
      press: () => start(url, name),
      face: <RotateCw {...icon} />,
    },
  }[sound?.phase ?? 'ready'];
  return (
    <Group testID="view-file" style={{ marginBottom: space.sm }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          paddingVertical: space.md,
          paddingHorizontal: space.md + 2,
        }}
      >
        <Pressable
          testID="sound-button"
          accessibilityRole="button"
          accessibilityLabel={`${button.label} ${name}`}
          onPress={button.press}
          style={({ pressed }) => ({
            width: TAP_TARGET,
            height: TAP_TARGET,
            borderRadius: radii.pill,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: pressed ? colors.accentSoft : colors.accentTint,
          })}
        >
          {button.face}
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{
              fontFamily: fonts.bodyMedium,
              fontSize: 15,
              lineHeight: 21,
              color: colors.ink,
            }}
          >
            {name}
          </Text>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.sm,
              minHeight: LINE_HEIGHT,
            }}
          >
            <SoundLine sound={sound} />
          </View>
        </View>
      </View>
    </Group>
  );
}
