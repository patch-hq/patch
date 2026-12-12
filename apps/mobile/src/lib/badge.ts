// Tiny helpers for computed UI bits — used by row & header components.

import { BADGE_TONE, stripMarkdown, type BadgeTone, type DisplayBadge } from '@patch/wire';
import type { ChatRow } from '../stores/types';
import type { ThemeColors } from './theme';

// Status-dot colour: the badge's tone (shared with web, @patch/wire) in the ACTIVE palette,
// so the dot tracks light/dark.
const TONE_COLOUR: Record<BadgeTone, keyof ThemeColors> = {
  working: 'waiting',
  permission: 'permission',
  accent: 'leaf',
  danger: 'red',
  muted: 'ink3',
};

export function badgeColor(b: DisplayBadge, colors: ThemeColors): string {
  return colors[TONE_COLOUR[BADGE_TONE[b]]];
}

export function previewLine(row: ChatRow): string {
  if (row.preview) return stripMarkdown(row.preview);
  if (row.chatStatus?.state === 'waiting_for_user') return 'waiting on you';
  if (row.chatStatus?.state === 'running') return '…';
  return '';
}
