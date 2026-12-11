// Desktop's delete glyph (packages/web/src/components/icons.tsx `DeleteIcon`): a
// lidded bin with a raised handle and two ribs. It is not in lucide, so it is drawn here.

import React from 'react';
import Svg, { Path } from 'react-native-svg';

export function BinIcon({
  size = 24,
  color,
}: {
  size?: number;
  color?: string;
}): React.ReactElement {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M4 6.5h16" />
      <Path d="M9.5 6.5V5A1.5 1.5 0 0 1 11 3.5h2A1.5 1.5 0 0 1 14.5 5v1.5" />
      <Path d="M6 6.5l1.2 12a2 2 0 0 0 2 1.8h5.6a2 2 0 0 0 2-1.8l1.2-12" />
      <Path d="M10 10.5l.3 6M14 10.5l-.3 6" />
    </Svg>
  );
}
