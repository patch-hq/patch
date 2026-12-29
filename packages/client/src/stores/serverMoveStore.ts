// The move of this server as the server last said it (`auth.ok` `serverMove`,
// `server.move.progress`). Whole each time; null when there is none.

import type { ServerMoveRecord } from '@patch/wire';
import type { Connection } from '../connection/index.js';
import { createAccountStore } from './accountStore.js';

interface ServerMoveState {
  move: ServerMoveRecord | null;
  set(move: ServerMoveRecord | null): void;
}

export const useServerMoveStore = createAccountStore<ServerMoveState>((set) => ({
  move: null,
  set: (move) => set({ move }),
}));

export function registerServerMoveEvents(conn: Connection): void {
  conn.onLink({
    authenticated: (ok) => useServerMoveStore.getState().set(ok.serverMove ?? null),
  });
  conn.own('server.move.progress', (event) => useServerMoveStore.getState().set(event.move));
}
