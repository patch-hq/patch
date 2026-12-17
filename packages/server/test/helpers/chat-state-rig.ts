import type { ChatQuery, WireEvent } from '@patch/wire';
import pino from 'pino';
import type { AccountStateLookup } from '../../src/chat-status.js';
import type { AwayHost } from '../../src/chat-status.js';
import { LiveChatState, type ChatStateOptions } from '../../src/live-chat-state.js';
import type { ChatState } from '../../src/chat-state.js';
import type { ChatSummary } from '../../src/chat-summary.js';
import { observe } from './observe.js';
import { testStore } from './store.js';

const quiet = pino({ level: 'silent' });
const awayHosts = new WeakMap<ChatState, Map<string, AwayHost>>();

/** A ChatState on a real roster, driven the way ingest drives it: the chat's row is held, then the frame applied. */
export async function stateRig(over: Partial<ChatStateOptions> = {}) {
  const store = await testStore(undefined, over.now);
  const state = new LiveChatState({ roster: store.roster, logger: quiet, ...over });
  const away = new Map<string, AwayHost>();
  awayHosts.set(state, away);
  state.connect({ awayOf: (hostId) => away.get(hostId) ?? null });
  return {
    state,
    store,
    roster: store.roster,
    get: (chatId: string): ChatSummary | undefined => state.held(chatId),
    observe: (event: object): Promise<void> => observe(state, event),
    /** The chats of a query in the order a list shows them (the active list by default). */
    async list(query: Omit<ChatQuery, 'text'> = { section: 'active' }): Promise<ChatSummary[]> {
      await state.settled();
      return (await store.roster.list(query, { limit: 500 })).chats;
    },
    onStatusChange: (listener: Parameters<LiveChatState['onStatus']>[0]) =>
      state.onStatus(listener),
    setOwedWork: (owed: (chatId: string) => boolean) => state.connect({ owed }),
    setAccounts: (accounts: { state: AccountStateLookup }) =>
      state.connect({ accountState: accounts.state }),
    async recompute(chatId: string): Promise<void> {
      await state.recompute(chatId);
      await state.settled();
    },
    async accountStatesChanged(): Promise<void> {
      state.accountStatesChanged();
      await state.settled();
    },
    markHeldExpired: (chatId: string, message: string) => state.markHeldExpired(chatId, message),
    /** Rows already at rest in the roster, as after a restart. */
    async seed(rows: ChatSummary[]): Promise<void> {
      for (const row of rows) await store.roster.upsert(row);
    },
    /** The host is away as `kind`, or back with null; resolves to the chats whose status moved. */
    markAway: (hostId: string, kind: 'restarting' | 'offline' | null) =>
      markAway(state, hostId, kind),
  };
}

export type StateRig = Awaited<ReturnType<typeof stateRig>>;

type Fields = Partial<
  Pick<
    ChatSummary,
    | 'status'
    | 'hidden'
    | 'snoozedUntil'
    | 'pinned'
    | 'pinnedAt'
    | 'lastUpdated'
    | 'lastUserActivity'
    | 'createdAt'
    | 'name'
    | 'statusSummary'
    | 'preview'
  >
> & {
  folder?: string;
  hostId?: string;
};

/** A chat the rig holds, as a host announced it (`chat.spawned`, then `chat.state`). */
export async function seedChat(
  rig: Pick<StateRig, 'observe'>,
  chatId: string,
  f: Fields = {},
): Promise<void> {
  const { folder = '/proj/a', hostId = 'h1', ...state } = f;
  await rig.observe({ type: 'chat.spawned', hostId, chatId, folder });
  await rig.observe({
    type: 'chat.state',
    permissionMode: 'auto',
    chatId,
    hostId,
    folder,
    lastUpdated: 1,
    status: 'active',
    ...state,
  } as WireEvent);
}

/** The host is away as `kind`, or back with null, for a state made by `stateRig`; resolves to the chats whose status moved. */
export function markAway(state: ChatState, hostId: string, kind: 'restarting' | 'offline' | null) {
  const away = awayHosts.get(state)!;
  if (kind === null) away.delete(hostId);
  else away.set(hostId, { kind, since: 1, hostName: hostId });
  return state.hostAwayChanged(hostId);
}
