import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { radii, space, useTheme } from '../../lib/theme';

/** The inset hairline between two rows of a group. */
export function Separator(): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        height: 1,
        marginHorizontal: space.md + 2,
        backgroundColor: colors.lineSoft,
      }}
    />
  );
}

/** Children with fragments opened up and empty slots dropped, so each real row is one entry. */
function flatten(children: React.ReactNode): React.ReactNode[] {
  return React.Children.toArray(children).flatMap((child) =>
    React.isValidElement<{ children?: React.ReactNode }>(child) && child.type === React.Fragment
      ? flatten(child.props.children)
      : [child],
  );
}

/** Rows with a hairline between each, for a Group or a section opened inside one. */
export function separated(children: React.ReactNode): React.ReactNode[] {
  return flatten(children).flatMap((child, i) => [
    ...(i > 0 ? [<Separator key={`sep-${i}`} />] : []),
    child,
  ]);
}

/** One rounded card of rows: no border, a hairline between rows. */
export function Group({
  children,
  testID,
  style,
}: {
  children: React.ReactNode;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID={testID}
      style={[
        { backgroundColor: colors.paperRaised, borderRadius: radii.lg, overflow: 'hidden' },
        style,
      ]}
    >
      {separated(children)}
    </View>
  );
}
