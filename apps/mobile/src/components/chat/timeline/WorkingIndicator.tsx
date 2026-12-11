import React from 'react';
import { Animated, Easing, View } from 'react-native';
import { radii, space, useTheme } from '../../../lib/theme';

/** One of three dots that blink together while the agent composes a reply. */
function TypingDot(): React.ReactElement {
  const colors = useTheme();
  const anim = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, {
          toValue: 1,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(anim, {
          toValue: 0,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [anim]);
  const opacity = anim.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] });
  return (
    <Animated.View
      style={{
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: colors.ink3,
        opacity,
      }}
    />
  );
}

export function WorkingIndicator(): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ alignSelf: 'flex-start', maxWidth: '85%', marginBottom: space.sm }}>
      <View
        style={{
          backgroundColor: colors.paperRaised,
          paddingHorizontal: space.md,
          paddingVertical: space.md,
          borderRadius: radii.lg,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
        }}
        accessibilityLabel="Claude is working"
      >
        <TypingDot />
        <TypingDot />
        <TypingDot />
      </View>
    </View>
  );
}
