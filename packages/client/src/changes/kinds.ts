// What a person can change while the link is down. Each kind carries an absolute value (set pinned,
// set the name, read up to the newest, snooze until T) or an id the device chose, so sending it twice
// does no harm, and says how it reads on screen before the server has taken it.

import type { ChatRow } from '../chat/row.js';
import { emptyRow } from '../chat/rows.js';
import { api, type PadCreateBody } from '../rest/endpoints/index.js';

type Spawn = Parameters<typeof api.createChat>[0] & { chatId: string };

interface Kind<B> {
  lane(body: B): string;
  send(body: B, signal: AbortSignal): Promise<unknown>;
  /** The chat's row as it reads with this change applied; `at` is when the person made it. */
  apply?(row: ChatRow, body: B, at: number): ChatRow;
  /** A change of this kind replaces the one still waiting in its lane. */
  replaces?: true;
  /** The id the change goes by on the server, when the device chose one. */
  idOf?(body: B): string;
}

const kind = <B>(k: Kind<B>): Kind<B> => k;

export const changeKinds = {
  'chat.spawn': kind<Spawn>({
    lane: (b) => b.chatId,
    idOf: (b) => b.chatId,
    send: (b, signal) => api.createChat({ ...b, localId: b.chatId }, signal),
  }),
  'chat.pin': kind<{ chatId: string; pinned: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.pinChat(b.chatId, b.pinned, signal),
    apply: (row, b, at) => ({ ...row, pinned: b.pinned, pinnedAt: b.pinned ? at : null }),
  }),
  'chat.rename': kind<{ chatId: string; name: string | null }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.renameChat(b.chatId, b.name, signal),
    apply: (row, b) => ({ ...row, name: b.name }),
  }),
  'chat.read': kind<{ chatId: string }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.readChats([b.chatId], signal),
    apply: (row) =>
      row.lastMessageSeq === undefined ? row : { ...row, readSeq: row.lastMessageSeq },
  }),
  'chat.snooze': kind<{ chatId: string; snoozedUntil: number | null; setId?: string }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.snoozeChat(b.chatId, b.snoozedUntil, b.setId, false, signal),
    apply: (row, b) => ({ ...row, snoozedUntil: b.snoozedUntil }),
  }),
  'chat.archive': kind<{ chatId: string; archived: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) => api.archiveChat(b.chatId, b.archived, signal),
    apply: (row, b) => ({ ...row, status: b.archived ? 'archived' : 'active' }),
  }),
  'chat.delete': kind<{ chatId: string; deleted: boolean }>({
    lane: (b) => b.chatId,
    replaces: true,
    send: (b, signal) =>
      b.deleted ? api.deleteChat(b.chatId, signal) : api.restoreChat(b.chatId, signal),
    apply: (row, b) => ({ ...row, status: b.deleted ? 'deleted' : 'active' }),
  }),
  'job.create': kind<{ id: string; body: object }>({
    lane: (b) => b.id,
    idOf: (b) => b.id,
    send: (b, signal) => api.createJob({ ...b.body, id: b.id }, signal),
  }),
  'job.patch': kind<{ id: string; body: object }>({
    lane: (b) => b.id,
    send: (b, signal) => api.patchJob(b.id, b.body, signal),
  }),
  'pad.patch': kind<{
    id: string;
    name?: string;
    device?: PadCreateBody['device'];
    share?: 'private' | 'link' | 'public';
  }>({
    lane: (b) => b.id,
    send: ({ id, ...patch }, signal) => api.patchPad(id, patch, signal),
  }),
  'view.mark': kind<{ id: string; itemId: string; verdict?: 'yes' | 'no' | null; note?: string }>({
    lane: (b) => b.id,
    send: ({ id, ...mark }, signal) => api.markView(id, mark, signal),
  }),
  'view.send': kind<{ id: string }>({
    lane: (b) => b.id,
    replaces: true,
    send: (b, signal) => api.sendView(b.id, signal),
  }),
};

export type ChangeName = keyof typeof changeKinds;
export type ChangeBody<N extends ChangeName> = Parameters<(typeof changeKinds)[N]['send']>[0];

/** The row a new chat reads as until the server has it. */
export const pendingChatRow = (spawn: Spawn): ChatRow => ({
  ...emptyRow(spawn.chatId, spawn.folder),
  hostId: spawn.hostId,
  name: spawn.name ?? null,
});
