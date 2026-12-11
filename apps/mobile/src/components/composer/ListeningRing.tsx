import React from 'react';
import { Animated, Easing } from 'react-native';
import { FIELD_BUTTON_SIZE } from './metrics';

/** A soft ring that swells and fades behind the mic while it is listening. */
export function ListeningRing({
  active,
  color,
}: {
  active: boolean;
  color: string;
}): React.ReactElement | null {
  const t = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!active) return;
    t.setValue(0);
    const loop = Animated.loop(
      Animated.timing(t, {
        toValue: 1,
        duration: 1200,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, t]);
  if (!active) return null;
  return (
    <Animated.View
      testID="mic-listening-ring"
      pointerEvents="none"
      style={{
        position: 'absolute',
        width: FIELD_BUTTON_SIZE,
        height: FIELD_BUTTON_SIZE,
        borderRadius: FIELD_BUTTON_SIZE / 2,
        backgroundColor: color,
        opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.28, 0] }),
        transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.15] }) }],
      }}
    />
  );
}
