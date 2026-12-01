import type { ReactElement } from 'react';
import type { LucideIcon } from 'lucide-react-native';

/**
 * Where a status item is shown: `aware` is a full-width line (the user must act or something is
 * wrong), `running` is counted under one spinner, `about` is one small icon. The sheet lists the
 * last two in full.
 */
export type StatusTier = 'aware' | 'running' | 'about';

export interface StatusAction {
  id: string;
  label: string;
  onPress: () => void;
  danger?: boolean;
}

export interface StatusItem {
  id: string;
  tier: StatusTier;
  icon: LucideIcon;
  /** Aware lines only: amber when waiting on the user, red when something is broken. */
  tone?: 'waiting' | 'broken';
  /** Beside the icon on the compact line (`2/5`, an artifact count). */
  count?: string;
  /** The aware line's text, or the sheet row's title. */
  summary: string;
  /** The summary is code (a shell command). */
  mono?: boolean;
  /** Running rows: what it is (agent, command, browser, job). */
  kind?: string;
  /** Appended to the kind, e.g. how long since a worker last did anything. */
  kindNote?: (now: number) => string | null;
  /** Right of the row in the sheet; called with the sheet's ticking clock. */
  clock?: (now: number) => string;
  /** Icon drawn in amber (a paused wake). */
  warn?: boolean;
  /** Ended rows only show when the sheet's "show ended" is on. */
  ended?: boolean;
  /** Expands under the row in the sheet. */
  detail?: ReactElement;
  /** When set, the row's expansion follows this instead of its own tap state. */
  expanded?: boolean;
  /** Buttons: on the aware line the first one; in the sheet inline, or under `detail` when there is one. */
  actions?: StatusAction[];
  /** Stops a running command; "Stop all" calls these. */
  stop?: () => void | Promise<void>;
  /** Tap, when it is not "expand the detail". */
  onPress?: () => void;
  testID?: string;
}

/** Order of the compact icons after Running; the only place it is decided. */
export const ABOUT_ORDER = [
  'goal',
  'tasks',
  'artifacts',
  'reminder',
  'wake',
  'parent',
  'job',
  'context',
  'archived',
  'hidden',
  'snoozed',
] as const;

/** Order of the full-width lines, most urgent first. */
export const AWARE_ORDER = [
  'permission',
  'browser-needs',
  'offline',
  'host-offline',
  'signed-out',
  'limit',
  'jobs-error',
  'strays-error',
] as const;

export interface ChatStatusModel {
  aware: StatusItem[];
  running: StatusItem[];
  about: StatusItem[];
}

function rank(order: readonly string[], id: string): number {
  const i = order.indexOf(id);
  return i === -1 ? order.length : i;
}

/** Sort items into tiers and put each tier in its fixed order; running keeps the order it was given. */
export function tierItems(items: ReadonlyArray<StatusItem | null>): ChatStatusModel {
  const held = items.filter((i): i is StatusItem => i !== null);
  return {
    aware: held
      .filter((i) => i.tier === 'aware')
      .sort((a, b) => rank(AWARE_ORDER, a.id) - rank(AWARE_ORDER, b.id)),
    running: held.filter((i) => i.tier === 'running'),
    about: held
      .filter((i) => i.tier === 'about')
      .sort((a, b) => rank(ABOUT_ORDER, a.id) - rank(ABOUT_ORDER, b.id)),
  };
}
