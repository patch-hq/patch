import type { ChatRow } from '../chat/row.js';
import { phaseOf, type ChangeEntry, type QueueEntry } from '@patch/outbox';
import { changeKinds, pendingChatRow, type ChangeName } from './kinds.js';

type Applying = { apply?(row: ChatRow, body: unknown, at: number): ChatRow };

/**
 * Whether a change is laid over what the server holds. One rule for every kind: a change that is not sent (refused,
 * or its hour ran out) is not applied, so the thing it touched is back as the server has it, carrying the not-sent
 * line. A creation is the exception, since there is no server copy to fall back to.
 */
export const isApplied = (e: ChangeEntry, now = Date.now()): boolean =>
  e.name === 'chat.spawn' || e.name === 'job.create' || phaseOf(e, now) !== 'notSent';

const changesByLane = (entries: readonly QueueEntry[]): Map<string, ChangeEntry[]> => {
  const lanes = new Map<string, ChangeEntry[]>();
  for (const e of entries) {
    if (e.kind !== 'change' || !isApplied(e)) continue;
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
 * and a row for every new chat the server does not have yet. A change that is not sent is not applied (`isApplied`). Cost is the rows plus the changes, however many of either.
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
