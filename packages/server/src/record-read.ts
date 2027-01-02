// The read half of the record, run on a reader's snapshot. Every statement is a key range or has a LIMIT, so
// what a read costs follows the size of the answer, not the size of the chat.

import type { StoppedBy, TurnOutcome, WireEvent } from '@patch/wire';
import { defineOps, defineStatements } from './db/registry.js';
import type { Tx } from './db/tx.js';
import { maxSeq, sideGet } from './record-apply.js';
import { UserMessageCollector, type UserMessageRow } from './record-activity.js';
import { pad } from './record-keys.js';
import type { PermissionRequest, PermissionResponse } from './record-rows.js';

/** One branch of a track, and the highest seq of it that belongs (`null`: all of it). */
export interface Segment {
  b: string;
  u: number | null;
}

/** Which entries make up a track: its segments, and the root branch an entry that names none is on. */
export interface TrackWhere {
  segs: Segment[];
  root: string | null;
}

/** `:segs` null is no filter. An entry that names no branch (`''`) is on the root. */
export const IN_TRACK = `(:segs IS NULL OR EXISTS (
  SELECT 1 FROM json_each(:segs) t
  WHERE json_extract(t.value, '$.b') = CASE WHEN events.branch = '' THEN :root ELSE events.branch END
    AND (json_extract(t.value, '$.u') IS NULL OR events.seq <= json_extract(t.value, '$.u'))))`;

const S = defineStatements('record.read', {
  holdsBlob: 'SELECT 1 FROM events WHERE blob_sha = :sha AND chat_id = :chatId LIMIT 1',
  after: `SELECT seq, branch, body FROM events
    WHERE chat_id = :chatId AND seq > :after AND ${IN_TRACK} ORDER BY seq LIMIT :n`,
  before: `SELECT seq, branch, body FROM events
    WHERE chat_id = :chatId AND seq < :before AND ${IN_TRACK} ORDER BY seq DESC LIMIT :n`,
  ofType: `SELECT seq, body FROM events WHERE chat_id = :chatId AND type = :type AND seq < :before ORDER BY seq DESC LIMIT :n`,
  lastMessages: `SELECT seq, body FROM events
    WHERE chat_id = :chatId AND type = 'chat.message'
      AND json_extract(body, '$.role') IN (SELECT value FROM json_each(:roles))
      AND json_type(body, '$.content') = 'text' AND json_extract(body, '$.content') <> ''
      AND ${IN_TRACK} ORDER BY seq DESC LIMIT :n`,
  messageCount: 'SELECT COUNT(*) AS n FROM msg_key WHERE chat_id = :chatId',
  branchAt: 'SELECT branch FROM events WHERE chat_id = :chatId AND seq = :seq',
  sideRange: `SELECT key, json FROM side
    WHERE chat_id = :chatId AND kind = :kind AND key >= :lo AND key <= :hi ORDER BY key`,
  sideAfter: `SELECT key, json FROM side
    WHERE chat_id = :chatId AND kind = :kind AND key > :after ORDER BY key LIMIT :n`,
  sideBefore: `SELECT key, json FROM side
    WHERE chat_id = :chatId AND kind = :kind AND key < :before ORDER BY key DESC LIMIT 1`,
  sideKeys: 'SELECT key FROM side WHERE chat_id = :chatId AND kind = :kind ORDER BY key',
  sideLast: `SELECT json FROM side WHERE chat_id = :chatId AND kind = :kind ORDER BY key DESC LIMIT 1`,
  userMessages: `SELECT k.chat_id, k.seq, k.ts, k.rowid AS row, e.body FROM msg_key k
    JOIN events e ON e.chat_id = k.chat_id AND e.seq = k.seq
    WHERE k.role = 'user' AND k.ts >= :since AND k.ts <= :until
      AND (k.ts > :afterTs OR (k.ts = :afterTs AND k.rowid > :afterRow))
    ORDER BY k.ts, k.rowid LIMIT :n`,
});

interface Question {
  request: PermissionRequest;
  response?: PermissionResponse;
  branchId: string;
}

type Entry = Record<string, unknown>;

export const params = (track: TrackWhere | null) => ({
  segs: track ? JSON.stringify(track.segs) : null,
  root: track?.root ?? null,
});

export function inTrack(
  track: TrackWhere | null,
  seq: number,
  branch: string | undefined,
): boolean {
  if (track === null) return true;
  const on = branch === undefined || branch === '' ? track.root : branch;
  const seg = track.segs.find((s) => s.b === on);
  return seg !== undefined && (seg.u === null || seq <= seg.u);
}

const LAST_SEQ = 10 ** 12 - 2;

interface EventRow {
  seq: number;
  body: string;
}

function eventRows(
  tx: Tx,
  statement: string,
  args: Record<string, string | number | null>,
): EventRow[] {
  return tx.all(statement, args) as unknown as EventRow[];
}

function highWater(tx: Tx, chatId: string): number {
  const top = maxSeq(tx, chatId);
  return top < 0 ? -1 : Math.max(top, sideGet<number>(tx, chatId, 'reach', '') ?? -1);
}

interface RecordedTurn {
  turnId: string;
  started?: { seq: number; branchId?: string };
  ended?: { seq: number; branchId?: string; outcome: TurnOutcome };
}

function lastTurnOf(tx: Tx, chatId: string, branchId: string): RecordedTurn | null {
  let before = '\uffff';
  for (;;) {
    const at = tx.get(S.sideBefore, { chatId, kind: 'tpos', before });
    if (at === undefined) return null;
    const { turnId } = JSON.parse(at.json as string) as { turnId: string };
    const turn = sideGet<RecordedTurn>(tx, chatId, 'turn', turnId)!;
    if ((turn.started ?? turn.ended)!.branchId === branchId) return turn;
    before = at.key as string;
  }
}

/** Entries with the provider-id mark a surface forks by. */
function marked(tx: Tx, chatId: string, rows: EventRow[]): Entry[] {
  if (rows.length === 0) return [];
  const lo = pad(Math.min(...rows.map((r) => r.seq)));
  const hi = pad(Math.max(...rows.map((r) => r.seq)));
  const refs = new Set(tx.all(S.sideRange, { chatId, kind: 'ref', lo, hi }).map((r) => r.key));
  return rows.map((r) => {
    const entry = JSON.parse(r.body) as Entry;
    return refs.has(pad(r.seq)) ? { ...entry, branchable: true } : entry;
  });
}

/** Answered questions whose place falls in `lo..hi`, each ahead of the first entry at or after its seq. */
function answeredIn(tx: Tx, chatId: string, lo: number, hi: number, track: TrackWhere | null) {
  const found: Array<{ seq: number; request: WireEvent; response: WireEvent }> = [];
  for (const place of tx.all(S.sideRange, {
    chatId,
    kind: 'qpos',
    lo: pad(lo),
    hi: `${pad(hi)}~`,
  })) {
    const { requestId } = JSON.parse(place.json as string) as { requestId: string };
    const q = sideGet<Question>(tx, chatId, 'q', requestId)!;
    const seq = (q.request as unknown as { seq: number }).seq;
    if (q.response !== undefined && inTrack(track, seq, q.branchId)) {
      found.push({ seq, request: q.request, response: q.response });
    }
  }
  return found;
}

function turnEndsIn(tx: Tx, chatId: string, lo: number, hi: number, track: TrackWhere | null) {
  const ends = tx.all(S.sideRange, { chatId, kind: 'turnend', lo: pad(lo), hi: `${pad(hi)}~` });
  return ends
    .map((r) => JSON.parse(r.json as string) as { seq: number; stoppedBy?: StoppedBy })
    .filter((e) => {
      const at = tx.get(S.branchAt, { chatId, seq: e.seq }) as { branch: string } | undefined;
      return inTrack(track, e.seq, at?.branch);
    });
}

export interface PageAsk {
  chatId: string;
  after?: number;
  before?: number;
  limit: number;
  /** The most bytes of entries a page carries, with at least one: a bigger run ends the page and says `more`. */
  maxBytes?: number;
  track: TrackWhere | null;
}

/** How many of the rows, nearest first, make a page of at most `limit` rows and `maxBytes` bytes, and never none. */
function pageSize(rows: EventRow[], limit: number, maxBytes: number): number {
  let bytes = 0;
  let n = 0;
  for (const row of rows.slice(0, limit)) {
    bytes += Buffer.byteLength(row.body);
    if (n > 0 && bytes > maxBytes) break;
    n++;
  }
  return n;
}

export const RECORD_READ = defineOps('record.read', {
  holdsBlob: (tx, p: { chatId: string; sha: string }) => tx.get(S.holdsBlob, p) !== undefined,

  page: (tx, p: PageAsk) => {
    const base = { chatId: p.chatId, n: p.limit + 1, ...params(p.track) };
    const forward = p.after !== undefined;
    const found = eventRows(
      tx,
      forward ? S.after : S.before,
      forward ? { ...base, after: p.after! } : { ...base, before: p.before ?? LAST_SEQ },
    );
    const size = pageSize(found, p.limit, p.maxBytes ?? Infinity);
    const more = found.length > size;
    // Backwards, the extra row is the entry just before the page: where the page's own questions begin.
    const previous = !forward && more ? found[size]!.seq : -1;
    const rows = forward ? found.slice(0, size) : found.slice(0, size).reverse();
    const reachesEnd = forward ? !more : p.before === undefined;
    const asked = answeredIn(
      tx,
      p.chatId,
      forward ? p.after! + 1 : previous + 1,
      reachesEnd ? LAST_SEQ : (rows.at(-1)?.seq ?? -1),
      p.track,
    );
    const entries: Entry[] = [];
    for (const e of marked(tx, p.chatId, rows)) {
      while (asked.length > 0 && asked[0]!.seq <= (e.seq as number)) {
        const q = asked.shift()!;
        entries.push(q.request as never, q.response as never);
      }
      entries.push(e);
    }
    for (const q of asked) entries.push(q.request as never, q.response as never);
    const seqs = rows.map((r) => r.seq);
    return {
      entries,
      more,
      through: highWater(tx, p.chatId),
      turnEnds:
        seqs.length === 0
          ? []
          : turnEndsIn(tx, p.chatId, Math.min(...seqs), Math.max(...seqs), p.track),
    };
  },

  latest: (tx, p: { chatId: string; types: string[]; limit: number; before?: number }) => {
    const rows = p.types.flatMap((type) =>
      eventRows(tx, S.ofType, { chatId: p.chatId, type, n: p.limit, before: p.before ?? LAST_SEQ }),
    );
    rows.sort((a, b) => b.seq - a.seq);
    return marked(tx, p.chatId, rows.slice(0, p.limit).reverse());
  },

  /** How many messages the chat has: the ones search lists, a person's and the agent's with text. */
  messageCount: (tx, p: { chatId: string }) => tx.get(S.messageCount, p)!.n as number,

  /** The last `limit` messages of these roles with text, oldest first. */
  lastMessages: (
    tx,
    p: { chatId: string; limit: number; roles: string[]; track: TrackWhere | null },
  ) =>
    eventRows(tx, S.lastMessages, {
      chatId: p.chatId,
      n: p.limit,
      roles: JSON.stringify(p.roles),
      ...params(p.track),
    })
      .reverse()
      .map((r) => JSON.parse(r.body) as WireEvent),

  since: (tx, p: { chatId: string; after: number; limit: number }) => {
    const rows = eventRows(tx, S.after, {
      chatId: p.chatId,
      after: p.after,
      n: p.limit + 1,
      ...params(null),
    });
    return { entries: marked(tx, p.chatId, rows.slice(0, p.limit)), more: rows.length > p.limit };
  },

  facts: (tx, p: { chatId: string }) => ({
    highWater: highWater(tx, p.chatId),
    turnCount: sideGet<number>(tx, p.chatId, 'turns', '') ?? 0,
    openTurn: (() => {
      const last = tx.get(S.sideLast, { chatId: p.chatId, kind: 'open' });
      const id =
        last === undefined
          ? undefined
          : (JSON.parse(last.json as string) as { turnId: string }).turnId;
      return id === undefined ? null : sideGet(tx, p.chatId, 'turn', id);
    })(),
  }),

  turns: (tx, p: { chatId: string; after: string; limit: number }) => {
    const rows = tx.all(S.sideAfter, {
      chatId: p.chatId,
      kind: 'tpos',
      after: p.after,
      n: p.limit + 1,
    });
    const page = rows.slice(0, p.limit);
    return {
      turns: page.map((r) =>
        sideGet(tx, p.chatId, 'turn', (JSON.parse(r.json as string) as { turnId: string }).turnId),
      ),
      next: rows.length > p.limit ? (page.at(-1)!.key as string) : null,
    };
  },

  /**
   * Where the chat's work stands in the record: the turn named, or else the branch's latest, the last message its
   * agent wrote on the track, and how far the record reaches.
   */
  work: (
    tx,
    p: { chatId: string; turnId: string | null; branchId: string; track: TrackWhere | null },
  ) => {
    const turn =
      p.turnId === null
        ? lastTurnOf(tx, p.chatId, p.branchId)
        : (sideGet<RecordedTurn>(tx, p.chatId, 'turn', p.turnId) ?? null);
    const said = eventRows(tx, S.lastMessages, {
      chatId: p.chatId,
      n: 1,
      roles: JSON.stringify(['assistant']),
      ...params(p.track),
    })[0];
    return {
      turn: turn && {
        id: turn.turnId,
        after: (turn.started ?? turn.ended)!.seq,
        outcome: turn.ended?.outcome ?? null,
      },
      said: said?.seq ?? null,
      through: highWater(tx, p.chatId),
    };
  },

  /** Every question on the chat that has no answer yet. */
  openQuestions: (tx, p: { chatId: string }) =>
    tx.all(S.sideKeys, { chatId: p.chatId, kind: 'openq' }).map((r) => {
      const q = sideGet<Question>(tx, p.chatId, 'q', r.key as string)!;
      return { ...q.request, branchId: q.branchId };
    }),

  /** The first turn, in the order they began, that has not ended or ended at or after `seq`. */
  turnFrom: (tx, p: { chatId: string; seq: number }) => {
    let found: unknown = null;
    let before = '\uffff';
    for (;;) {
      const at = tx.get(S.sideBefore, { chatId: p.chatId, kind: 'tpos', before });
      if (at === undefined) return found;
      const turnId = (JSON.parse(at.json as string) as { turnId: string }).turnId;
      const turn = sideGet<{ ended?: { seq: number } }>(tx, p.chatId, 'turn', turnId)!;
      if (turn.ended !== undefined && turn.ended.seq < p.seq) return found;
      found = turn;
      before = at.key as string;
    }
  },

  nativeRef: (tx, p: { chatId: string; seq: number }) =>
    sideGet(tx, p.chatId, 'ref', pad(p.seq)) ?? null,

  /** Pages by (ts, row): `after` is the last row of the page before. */
  userMessages: (
    tx,
    p: { since: number; until: number; after: { ts: number; row: number } | null; limit: number },
  ) => {
    const rows = tx.all(S.userMessages, {
      since: p.since,
      until: p.until,
      afterTs: p.after?.ts ?? -1,
      afterRow: p.after?.row ?? -1,
      n: p.limit + 1,
    });
    const page = rows.slice(0, p.limit);
    const collected: UserMessageRow[] = [];
    const collectors = new Map<string, UserMessageCollector>();
    for (const r of page) {
      const chatId = r.chat_id as string;
      let collector = collectors.get(chatId);
      if (!collector) {
        collector = new UserMessageCollector(p.since, p.until, collected);
        collectors.set(chatId, collector);
      }
      // A note ahead of the message can mark it as the host's own doing.
      const before = eventRows(tx, S.before, {
        chatId,
        before: r.seq as number,
        n: 1,
        ...params(null),
      })[0];
      const note = before && (JSON.parse(before.body) as WireEvent);
      if (note?.type === 'chat.note') collector.take(note);
      collector.take(JSON.parse(r.body as string) as WireEvent);
    }
    const last = page.at(-1);
    return {
      rows: collected,
      next:
        rows.length > p.limit && last ? { ts: last.ts as number, row: last.row as number } : null,
    };
  },
});
