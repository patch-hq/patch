import type { ReactElement } from 'react';
import type { LucideIcon } from 'lucide-react-native';
import type { AgentEntry, ArtifactRef } from '@patch/wire';

/**
 * Where a status item is shown: `aware` is a full-width line (the user must act or something is
 * wrong); `running` and `about` are rows in the sheet, and `about` is also a chip on the strip.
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
  /** Running rows: what it is (command, browser, job). */
  kind?: string;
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

export interface ChatStatusModel {
  aware: StatusItem[];
  /** Everything running but the agents, which have their own row above the composer. */
  running: StatusItem[];
  /** The goal and what the chat is about; each is a chip on the strip and a row in the sheet. */
  about: StatusItem[];
  /** Artifacts and pads. */
  artifacts: ArtifactRef[];
  /** Live background work the wire counts; the running list also holds ended items and errors. */
  backgroundCount: number;
  agents: AgentEntry[];
  openArtifact: (a: ArtifactRef) => void;
}
