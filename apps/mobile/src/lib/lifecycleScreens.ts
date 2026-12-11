// The Chats tab's cold-storage screens (spec/15 ## Lifecycle screens), as one
// table: the ⋯ menu draws its tiles from it, the route finds its screen in it,
// and each paged screen reads its endpoint and its "is this row still here" test
// from it. Desktop's order (spec/14 § Sidebar).

import type React from 'react';
import { Archive, Clock, EyeOff, Zap } from 'lucide-react-native';
import type { PagedChatFilter } from '../api/rest';
import { BinIcon } from '../components/BinIcon';
import { isHidden, type ChatRow } from '../stores/types';
import { EMPTY_STATES } from './emptyStates';

export type LifecycleKind = 'hidden' | 'archived' | 'snoozed' | 'deleted' | 'automations';

interface Screen {
  title: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  empty: { title: string; body: string };
  /**
   * How a screen of chats the roster does not hold gets them: the server query that pages
   * them, and whether a loaded row still belongs, so a chat moved elsewhere drops out.
   * Snoozed has none: the roster already holds its chats.
   */
  paged?: { filter: PagedChatFilter; holds: (row: ChatRow) => boolean };
}

export const LIFECYCLE_SCREENS: Record<LifecycleKind, Screen> = {
  hidden: {
    title: 'Hidden',
    icon: EyeOff,
    empty: EMPTY_STATES.hidden,
    paged: { filter: 'hidden=only', holds: isHidden },
  },
  archived: {
    title: 'Archived',
    icon: Archive,
    empty: EMPTY_STATES.archived,
    paged: { filter: 'archived=only', holds: (r) => r.status === 'archived' },
  },
  snoozed: { title: 'Snoozed', icon: Clock, empty: EMPTY_STATES.snoozed },
  deleted: {
    title: 'Deleted',
    icon: BinIcon,
    empty: EMPTY_STATES.deleted,
    paged: { filter: 'deleted=only', holds: (r) => r.status === 'deleted' },
  },
  automations: {
    title: 'Automations',
    icon: Zap,
    empty: EMPTY_STATES.automations,
    paged: { filter: 'automations=only', holds: (r) => typeof r.jobId === 'string' },
  },
};

export const LIFECYCLE_KINDS = Object.keys(LIFECYCLE_SCREENS) as LifecycleKind[];

export function isLifecycleKind(v: string | undefined): v is LifecycleKind {
  return v !== undefined && v in LIFECYCLE_SCREENS;
}
