import type { ChatRow } from '../chat/row.js';
import type { ChangeEntry, QueueEntry } from '@patch/outbox';
import { changeKinds, pendingChatRow, type ChangeName } from './kinds.js';

type Applying = { apply?(row: ChatRow, body: unknown, at: number): ChatRow };

const changesByLane = (entries: readonly QueueEntry[]): Map<string, ChangeEntry[]> => {
  const lanes = new Map<string, ChangeEntry[]>();
  for (const e of entries) {
    if (e.kind !== 'change') continue;
    const lane = lanes.get(e.lane);
    if (lane) lane.push(e);
    else lanes.set(e.lane, [e]);
  }
  for (const lane of lanes.values()) lane.sort((a, b) => a.at - b.at);
  return lanes;
};

function applyAll(row: ChatRow, changes: readonly ChangeEntry[]): ChatRow {
  return changes.reduce((r, c) => {
    const { apply } = changeKinds[c.name as ChangeName] as Applying;
    return apply ? apply(r, c.body, Math.floor(c.at / 1000)) : r;
  }, row);
}

/**
 * The chat list as the person left it: each row with the changes still in the outbox applied in order,
 * and a row for every new chat the server does not have yet. A change that is not sent is still applied;
 * the outbox says it is not sent. Cost is the rows plus the changes, however many of either.
 */
export function foldChats(rows: readonly ChatRow[], entries: readonly QueueEntry[]): ChatRow[] {
  const lanes = changesByLane(entries);
  if (lanes.size === 0) return rows as ChatRow[];
  const seen = new Set<string>();
  const out = rows.map((row) => {
    seen.add(row.chatId);
    const changes = lanes.get(row.chatId);
    return changes ? applyAll(row, changes) : row;
  });
  for (const [lane, changes] of lanes) {
    const spawn = changes.find((c) => c.name === 'chat.spawn');
    if (spawn && !seen.has(lane)) {
      out.push(
        applyAll(pendingChatRow(spawn.body as Parameters<typeof pendingChatRow>[0]), changes),
      );
    }
  }
  return out;
}
