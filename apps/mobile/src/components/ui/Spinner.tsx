import React from 'react';
import { Animated, Easing, type StyleProp, type ViewStyle } from 'react-native';
import { LoaderCircle } from 'lucide-react-native';

/** The turning LoaderCircle that marks something running, as on desktop. */
export function Spinner({
  size = 16,
  color,
  testID = 'spinner',
  style,
}: {
  size?: number;
  color: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement {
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
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={[{ transform: [{ rotate }] }, style]}
    >
      <LoaderCircle size={size} color={color} />
    </Animated.View>
  );
}
