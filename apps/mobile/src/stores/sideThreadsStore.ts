// Side-thread tabs on the phone: the "panel" is the pushed screen (`app/chats/[chatId]/threads.tsx`),
// so there is nothing to open or close here beyond the shared per-chat core.

import { create } from 'zustand';
import { createSideThreadsCore, type SideThreadsCore } from '@patch/client';

export const useSideThreadsStore = create<SideThreadsCore>((set) => createSideThreadsCore(set));
