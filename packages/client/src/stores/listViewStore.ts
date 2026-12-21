// How the chat list is shown — its filter, grouping and sort (spec/05 § List view). The server owns it, one
// choice for the account, so a change on any surface reaches every other. The device keeps the last value and
// any change the server has not yet heard, so a cold start offline opens on the same view and the change is
// sent once the link is back.

import { DEFAULT_LIST_VIEW, ListView } from '@patch/wire';
import { create } from 'zustand';
import { NOT_CONNECTED_MESSAGE } from '../connection/connection.js';
import { deliveryPlatform, platform, whenConfigured } from '../platform.js';

const STORAGE_KEY = 'patch.listView.v1';

interface Stored {
  view: ListView;
  /** Changes made here the server has not yet answered with. */
  owed: Partial<ListView>;
}

export interface ListViewState extends ListView {
  owed: Partial<ListView>;
  /** The user changed the view here. */
  set(patch: Partial<ListView>): void;
  /** The server's view. Held back while it does not yet carry a change made here. */
  apply(view: ListView): void;
  /** Tell the server what it is owed, if the link is up. */
  flush(): void;
}

function viewOf(s: ListView): ListView {
  return { filter: s.filter, grouping: s.grouping, chatSort: s.chatSort, groupSort: s.groupSort };
}

function readStored(): Stored | null {
  const raw = platform().storage.getString(STORAGE_KEY);
  if (raw === undefined) return null;
  try {
    const stored = JSON.parse(raw) as { view?: unknown; owed?: unknown };
    return {
      view: ListView.parse(stored.view),
      owed: ListView.partial().parse(stored.owed ?? {}),
    };
  } catch (e) {
    console.error('stored list view unreadable, dropped:', (e as Error).message);
    platform().storage.remove(STORAGE_KEY);
    return null;
  }
}

export const useListViewStore = create<ListViewState>((set, get) => ({
  ...DEFAULT_LIST_VIEW,
  owed: {},
  set(patch) {
    set({ ...patch, owed: { ...get().owed, ...patch } });
    get().flush();
  },
  apply(view) {
    const { owed } = get();
    const keys = Object.keys(owed) as (keyof ListView)[];
    if (!keys.every((k) => owed[k] === view[k])) return;
    set({ ...view, owed: {} });
  },
  flush() {
    const { owed } = get();
    if (Object.keys(owed).length === 0) return;
    try {
      deliveryPlatform().send({ type: 'list_view.set', ...owed });
    } catch (err) {
      if ((err as Error).message === NOT_CONNECTED_MESSAGE) return;
      throw err;
    }
  },
}));

whenConfigured(() => {
  const stored = readStored();
  if (stored) useListViewStore.setState({ ...stored.view, owed: stored.owed });
  useListViewStore.subscribe((state) => {
    platform().storage.set(STORAGE_KEY, JSON.stringify({ view: viewOf(state), owed: state.owed }));
  });
});
