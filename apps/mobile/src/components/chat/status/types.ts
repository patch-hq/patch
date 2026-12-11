import type { ReactElement } from 'react';
import type { LucideIcon } from 'lucide-react-native';
import type { ArtifactRef } from '@patch/wire';

/**
 * Where a status item is shown: `aware` is a full-width line (the user must act or something is
 * wrong); `running` and `about` are chips on the strip and rows in the sheet.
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
  /** Beside the summary on its chip (`2/5`). */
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

/** Order of the full-width lines, most urgent first. */
const AWARE_ORDER = [
  'permission',
  'offline',
  'host-offline',
  'signed-out',
  'limit',
  'jobs-error',
  'strays-error',
] as const;

/** Most urgent first; anything not listed comes last. */
export function sortAware(items: StatusItem[]): StatusItem[] {
  const rank = (id: string): number => {
    const i = (AWARE_ORDER as readonly string[]).indexOf(id);
    return i === -1 ? AWARE_ORDER.length : i;
  };
  return items.sort((a, b) => rank(a.id) - rank(b.id));
}

/** One labelled chip on the strip; a tap without its own `onPress` opens the sheet at its `kind`. */
export interface StatusChip {
  id: string;
  kind: string;
  label: string;
  count?: string | undefined;
  warn?: boolean | undefined;
  /** Absent for the running chip, which shows a spinner. */
  icon?: LucideIcon;
  onPress?: () => void;
}

export interface ChatStatusModel {
  aware: StatusItem[];
  running: StatusItem[];
  about: StatusItem[];
  artifacts: ArtifactRef[];
  chips: StatusChip[];
  /** Artifacts past the chips. */
  overflow: number;
  openArtifact: (a: ArtifactRef) => void;
}
