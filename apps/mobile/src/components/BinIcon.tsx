// Desktop's delete glyph (packages/web/src/components/icons.tsx `DeleteIcon`): a
// lidded bin with a raised handle and two ribs. Not in lucide; both draw the shared path data.

import React from 'react';
import Svg, { Path } from 'react-native-svg';
import { deleteBinPaths } from '../lib/iconPaths.generated';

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
      {deleteBinPaths.map((d) => (
        <Path key={d} d={d} />
      ))}
    </Svg>
  );
}
