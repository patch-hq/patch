// PinIcon — the one pin glyph for a chat. Pinned is a filled leaf-green pin, not pinned is an outline
// in the ordinary icon ink, so the state reads from the icon alone.
import React, { type ReactElement } from 'react';
import { Pin } from 'lucide-react-native';
import { useTheme } from '../lib/theme';

export function PinIcon({ pinned, size }: { pinned: boolean; size: number }): ReactElement {
  const colors = useTheme();
  return pinned ? (
    <Pin size={size} color={colors.leaf} fill={colors.leaf} />
  ) : (
    <Pin size={size} color={colors.ink2} />
  );
}
