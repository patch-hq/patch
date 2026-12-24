// The glance cards Patch is holding (spec/16 § Glance cards), mirrored from the
// server: the greeting carries every card and `cards.changed` replaces the list
// after each change, including when one expires. Nothing is timed out here.

import { createAccountStore } from './accountStore.js';
import { errorCopy, type GlanceCard } from '@patch/wire';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';

interface CardsState {
  cards: GlanceCard[];
  apply(cards: GlanceCard[]): void;
  dismiss(id: string): Promise<void>;
}

export const useCardsStore = createAccountStore<CardsState>((set) => ({
  cards: [],
  apply: (cards) => set({ cards }),
  async dismiss(id) {
    try {
      await api.dismissCard(id);
    } catch (e) {
      platform().toast.error(errorCopy.failed('dismiss'), { detail: e as Error });
    }
  },
}));
