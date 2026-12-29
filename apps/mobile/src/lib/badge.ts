// Tiny helpers for computed UI bits — used by row & header components.

import { BADGE_TONE, stripMarkdown, type BadgeTone, type DisplayBadge } from '@patch/wire';
import { type ChatRow } from '@patch/client';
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

/** A home-screen widget's line for a chat. A running chat's reply is still being written, so it is not quoted. */
export function homeLine(row: ChatRow, badge: DisplayBadge): string {
  return badge === 'working' ? (row.statusSummary ?? 'Running') : previewLine(row);
}

export function previewLine(row: ChatRow): string {
  if (row.lastReply) return stripMarkdown(row.lastReply);
  if (row.chatStatus?.state === 'waiting_for_user') return 'waiting on you';
  if (row.chatStatus?.state === 'running') return '…';
  return '';
}
