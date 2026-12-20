// What the composer hides while a send is in flight: the chips the send took, and a first send moving its files onto the chat it just created.

import { create } from 'zustand';

interface AttachmentSending {
  /** draftKey -> chips hidden while the send that took them is in flight. */
  sending: Record<string, string[]>;
  /** draftKey -> its files are being moved to the chat a first send just created. */
  resolving: Record<string, boolean>;
  setSending(draftKey: string, keys: string[], on: boolean): void;
  setResolving(draftKey: string, on: boolean): void;
}

export const useAttachmentSending = create<AttachmentSending>((set) => ({
  sending: {},
  resolving: {},
  setSending(draftKey, keys, on) {
    set((s) => {
      const cur = s.sending[draftKey] ?? [];
      const next = on ? [...cur, ...keys] : cur.filter((k) => !keys.includes(k));
      const sending = { ...s.sending };
      if (next.length === 0) delete sending[draftKey];
      else sending[draftKey] = next;
      return { sending };
    });
  },
  setResolving: (draftKey, on) => set((s) => ({ resolving: { ...s.resolving, [draftKey]: on } })),
}));
