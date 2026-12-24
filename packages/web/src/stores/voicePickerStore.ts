// Whether the voice picker is open. Turning Read aloud on and pressing Change on its Settings
// page are the only things that open it.

import { create } from 'zustand';

interface VoicePickerState {
  open: boolean;
  show(): void;
  close(): void;
}

export const useVoicePickerStore = create<VoicePickerState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
}));

export const openVoicePicker = (): void => useVoicePickerStore.getState().show();
