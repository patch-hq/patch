// The one place a chat that keeps its id changes host (spec/04 § Moving to another host).
//
// The row's host switches first, so from then on the old host's entries for the chat are refused. Once what
// was already on its way to the record has landed, the server knows where the new host numbers from, and says
// so in `chat.moved` to both hosts. What the old host was still owed for the chat goes to the new one.

import type { ChatInputSource, ChatStateEvent, WireEvent } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import type { HostIngest } from './host-ingest.js';
import type { HostLink } from './host-link.js';
import type { RecordStore } from './record-store.js';

const SERVER_SURFACE = '_server';

export interface ChatRehomeDeps {
  chatState: Pick<ChatState, 'open' | 'rehome'>;
  records: Pick<RecordStore, 'nextSeq'>;
  ingest: Pick<HostIngest, 'drained'>;
  hostLink: Pick<HostLink, 'sendTo' | 'moveOwed'>;
  broadcast: (event: ChatStateEvent) => void;
  idGenerator: () => string;
}

export interface ChatMove {
  chatId: string;
  toHostId: string;
  /** Where it runs on the new host; absent is that host's default, which a chat with a row cannot have. */
  folder?: string;
  /** What to say to the chat on its new host. */
  message?: string;
  /** The chat whose agent says it; absent when the user does. */
  source?: ChatInputSource | undefined;
}

/** A chat with no row yet is only told where to start: its first host announces it. */
export async function rehomeChat(deps: ChatRehomeDeps, move: ChatMove): Promise<void> {
  const { chatId, toHostId, folder, message, source } = move;
  const row = await deps.chatState.open(chatId);
  const fromHostId = row?.hostId;
  // A repeat of a move that is done changes nothing.
  if (row && row.hostId === toHostId && row.folder === folder) return;
  if (row) {
    if (folder === undefined)
      throw new Error(`rehomeChat: ${chatId} needs a folder on its new host`);
    const state = await deps.chatState.rehome(chatId, toHostId, folder);
    if (state) deps.broadcast(state);
  }
  await deps.ingest.drained();
  const moved: WireEvent = {
    type: 'chat.moved',
    chatId,
    toHostId,
    nextSeq: await deps.records.nextSeq(chatId),
    ...(folder !== undefined ? { folder } : {}),
    // The branch the chat is on goes with it: the new host would otherwise write on the main branch.
    ...(row ? { track: { branches: row.branches, activeBranchId: row.activeBranchId } } : {}),
    // As do its switched-off tools. A host it stays on holds its own list.
    ...(row?.disabledTools !== undefined && row.hostId !== toHostId
      ? { disabledTools: row.disabledTools }
      : {}),
  };
  for (const hostId of new Set([fromHostId, toHostId])) {
    if (hostId !== undefined) deps.hostLink.sendTo(hostId, SERVER_SURFACE, moved);
  }
  if (fromHostId !== undefined && fromHostId !== toHostId) {
    deps.hostLink.moveOwed(fromHostId, toHostId, chatId, moved);
  }
  if (message) {
    // Straight into the inbox, behind `chat.moved`: the new host has to hold the chat before it hears the message.
    deps.hostLink.sendTo(
      toHostId,
      SERVER_SURFACE,
      {
        type: 'chat.input',
        chatId,
        message,
        localId: deps.idGenerator(),
        ...(source === undefined ? {} : { origin: 'machine', source }),
      },
      { direct: true },
    );
  }
}
