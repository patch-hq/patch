// The move of this server as the server last said it (`auth.ok` `serverMove`,
// `server.move.progress`). Whole each time; null when there is none.

import { create } from 'zustand';
import type { ServerMoveRecord } from '@patch/wire';

interface ServerMoveState {
  move: ServerMoveRecord | null;
  set(move: ServerMoveRecord | null): void;
}

export const useServerMoveStore = create<ServerMoveState>((set) => ({
  move: null,
  set: (move) => set({ move }),
}));
