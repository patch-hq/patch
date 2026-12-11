// What the Chats tab's cold-storage screens (spec/15 ## Lifecycle screens) draw
// that the wire's view table does not hold: each one's icon and empty-state copy.
// What a screen filters, sorts and does in bulk is `SECTION_VIEWS`.

import type React from 'react';
import { Archive, Clock, EyeOff, Zap } from 'lucide-react-native';
import type { ViewKind } from '@patch/wire';
import { BinIcon } from '../components/BinIcon';
import { EMPTY_STATES } from './emptyStates';

export const LIFECYCLE_SCREENS: Record<
  ViewKind,
  {
    icon: React.ComponentType<{ size?: number; color?: string }>;
    empty: { title: string; body: string };
  }
> = {
  hidden: { icon: EyeOff, empty: EMPTY_STATES.hidden },
  archived: { icon: Archive, empty: EMPTY_STATES.archived },
  snoozed: { icon: Clock, empty: EMPTY_STATES.snoozed },
  deleted: { icon: BinIcon, empty: EMPTY_STATES.deleted },
  automations: { icon: Zap, empty: EMPTY_STATES.automations },
};
