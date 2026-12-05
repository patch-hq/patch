// The glance cards Patch is holding (spec/16 § Glance cards), mirrored from the
// server: the greeting carries every card and `cards.changed` replaces the list
// after each change, including when one expires. Nothing is timed out here.

import { create } from 'zustand';
import type { GlanceCard } from '@patch/wire';
import { api } from '../api/rest.js';
import { useUiStore } from './uiStore.js';
import { errorCopy } from '@patch/wire';

interface CardsState {
  cards: GlanceCard[];
  apply(cards: GlanceCard[]): void;
  dismiss(id: string): Promise<void>;
}

export const useCardsStore = create<CardsState>((set) => ({
  cards: [],
  apply: (cards) => set({ cards }),
  async dismiss(id) {
    try {
      await api.dismissCard(id);
    } catch (e) {
      useUiStore
        .getState()
        .pushError(errorCopy.failed('dismiss'), { detail: (e as Error).message });
    }
  },
}));
