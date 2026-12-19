// The write half of the record: rows in, outcomes out, inside the writer's transaction. The batch commits
// once, so a resolved write is on the disk. Side rows are keyed so every read is a key range:
//   ref      seq                      the provider's id for an entry
//   turn     turnId                   {turnId, started?, ended?}
//   tpos     seq:at:turnId            where the turn sits in the order they began
//   open     seq:at:turnId            a turn started and not yet ended
//   turnend  seq:turnId               a turn a person ended, by the seq it ended at
//   turns    ''                       how many turns there are
//   q        requestId                a question, and its answer when it has one
//   qpos     seq:requestId            where the question sits in the record
//   openq    requestId                a question with no answer yet
//   reach    ''                       how far the host's log reaches with events kept nowhere here
//   parent   ''                       the chat this one is a subagent of

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { defineOps, defineStatements } from './db/registry.js';
import type { Tx } from './db/tx.js';
import { identityOf, pad } from './record-keys.js';
import type {
  BlobBody,
  Outcome,
  PermissionRequest,
  PermissionResponse,
  Row,
  TurnBoundary,
} from './record-rows.js';

const S = defineStatements('record', {
  getEvent: 'SELECT branch, body FROM events WHERE chat_id = :chatId AND seq = :seq',
  insertEvent: `INSERT INTO events (chat_id, seq, branch, type, ts, fmt, body, blob_sha)
    VALUES (:chatId, :seq, :branch, :type, :ts, 1, :body, :blobSha)`,
  deleteEvent: 'DELETE FROM events WHERE chat_id = :chatId AND seq = :seq',
  setBranch: 'UPDATE events SET branch = :branch WHERE chat_id = :chatId AND seq = :seq',
  previousBranch: `SELECT branch FROM events WHERE chat_id = :chatId AND seq < :seq ORDER BY seq DESC LIMIT 1`,
  maxSeq: 'SELECT seq FROM events WHERE chat_id = :chatId ORDER BY seq DESC LIMIT 1',
  getSide: 'SELECT json FROM side WHERE chat_id = :chatId AND kind = :kind AND key = :key',
  putSide: `INSERT INTO side (chat_id, kind, key, json) VALUES (:chatId, :kind, :key, :json)
    ON CONFLICT (chat_id, kind, key) DO UPDATE SET json = excluded.json`,
  delSide: 'DELETE FROM side WHERE chat_id = :chatId AND kind = :kind AND key = :key',
});

export function sideGet<T>(tx: Tx, chatId: string, kind: string, key: string): T | undefined {
  const row = tx.get(S.getSide, { chatId, kind, key });
  return row === undefined ? undefined : (JSON.parse(row.json as string) as T);
}

function sidePut(tx: Tx, chatId: string, kind: string, key: string, value: unknown): void {
  tx.run(S.putSide, { chatId, kind, key, json: JSON.stringify(value) });
}

function sideDel(tx: Tx, chatId: string, kind: string, key: string): void {
  tx.run(S.delSide, { chatId, kind, key });
}

/** The highest seq the chat holds, or -1 for a chat with no events. */
export function maxSeq(tx: Tx, chatId: string): number {
  return (tx.get(S.maxSeq, { chatId })?.seq as number | undefined) ?? -1;
}

/** Content-addressed, so a second write of the same body changes nothing; synced before the commit that names it. */
function storeBlob(blobDir: string, blob: BlobBody): void {
  const path = join(blobDir, blob.sha.slice(0, 2), blob.sha.slice(2));
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, blob.json);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

type EventRow = Extract<Row, { kind: 'event' }>;

function applyEvent(tx: Tx, row: EventRow, blobDir: string): Outcome {
  const { chatId, seq } = row;
  const held = tx.get(S.getEvent, { chatId, seq }) as { branch: string; body: string } | undefined;
  const heldRef = sideGet<unknown>(tx, chatId, 'ref', pad(seq)) ?? null;
  // A resend without the provider id or branch never takes either away.
  const ref = row.ref ?? heldRef;
  const branch = row.branch !== '' || held === undefined ? row.branch : held.branch;
  if (held !== undefined) {
    if (identityOfBody(held.body) !== row.identity) return 'conflict';
    if (held.body === row.body) {
      if (JSON.stringify(ref) === JSON.stringify(heldRef) && branch === held.branch)
        return 'duplicate';
      tx.run(S.setBranch, { chatId, seq, branch });
      putRef(tx, chatId, seq, ref);
      return 'duplicate';
    }
    tx.run(S.deleteEvent, { chatId, seq });
  }
  if (row.blob) storeBlob(blobDir, row.blob);
  tx.run(S.insertEvent, {
    chatId,
    seq,
    branch,
    type: row.type,
    ts: row.ts,
    body: row.body,
    blobSha: row.blob?.sha ?? null,
  });
  putRef(tx, chatId, seq, ref);
  return held === undefined ? 'new' : 'updated';
}

function identityOfBody(body: string): string {
  return identityOf(JSON.parse(body) as WireEvent);
}

function putRef(tx: Tx, chatId: string, seq: number, ref: unknown): void {
  if (ref === null) sideDel(tx, chatId, 'ref', pad(seq));
  else sidePut(tx, chatId, 'ref', pad(seq), ref);
}

interface Turn {
  turnId: string;
  started?: TurnBoundary;
  ended?: TurnBoundary;
}

/** The rows that index a turn: where it began, whether it is open, and where a person ended it. */
function turnIndexes(turn: Turn): Array<[kind: string, key: string, json: unknown]> {
  const first = (turn.started ?? turn.ended)!;
  const place = `${pad(first.seq)}:${pad(first.at)}:${turn.turnId}`;
  const out: Array<[string, string, unknown]> = [['tpos', place, { turnId: turn.turnId }]];
  if (turn.started && !turn.ended) out.push(['open', place, { turnId: turn.turnId }]);
  const end = turn.ended;
  if (
    end?.type === 'chat.turn_ended' &&
    (end.outcome === 'stopped' || end.outcome === 'interrupted')
  ) {
    out.push([
      'turnend',
      `${pad(end.seq)}:${turn.turnId}`,
      {
        turnId: turn.turnId,
        cause: end.outcome,
        ...(end.stoppedBy !== undefined ? { stoppedBy: end.stoppedBy } : {}),
        seq: end.seq,
      },
    ]);
  }
  return out;
}

function applyTurn(tx: Tx, chatId: string, boundary: TurnBoundary): Outcome {
  const held = sideGet<Turn>(tx, chatId, 'turn', boundary.turnId);
  const part = boundary.type === 'chat.turn_started' ? 'started' : 'ended';
  if (held && JSON.stringify(held[part]) === JSON.stringify(boundary)) return 'duplicate';
  const next: Turn = { ...held, turnId: boundary.turnId, [part]: boundary };
  if (held) for (const [kind, key] of turnIndexes(held)) sideDel(tx, chatId, kind, key);
  else sidePut(tx, chatId, 'turns', '', (sideGet<number>(tx, chatId, 'turns', '') ?? 0) + 1);
  for (const [kind, key, json] of turnIndexes(next)) sidePut(tx, chatId, kind, key, json);
  sidePut(tx, chatId, 'turn', boundary.turnId, next);
  return held?.[part] === undefined ? 'new' : 'updated';
}

interface Question {
  request: PermissionRequest;
  response?: PermissionResponse;
  branchId?: string;
}

function applyQuestion(tx: Tx, row: Extract<Row, { kind: 'question' }>): Outcome {
  const { chatId, request } = row;
  const held = sideGet<Question>(tx, chatId, 'q', request.requestId);
  if (held && JSON.stringify(held.request) === JSON.stringify(request)) return 'duplicate';
  const seq = (request as { seq?: unknown }).seq;
  // A question that names no branch is on the one the entry before it is: fixed now, so a read never looks.
  const before =
    typeof seq === 'number'
      ? (tx.get(S.previousBranch, { chatId, seq }) as { branch: string } | undefined)?.branch
      : undefined;
  const branchId = row.branchId ?? held?.branchId ?? (before === '' ? undefined : before);
  const next: Question = { ...held, request, ...(branchId !== undefined ? { branchId } : {}) };
  sidePut(tx, chatId, 'q', request.requestId, next);
  if (next.response === undefined) sidePut(tx, chatId, 'openq', request.requestId, {});
  if (typeof seq === 'number') {
    sidePut(tx, chatId, 'qpos', `${pad(seq)}:${request.requestId}`, {
      requestId: request.requestId,
    });
  }
  return held ? 'updated' : 'new';
}

function applyAnswer(tx: Tx, row: Extract<Row, { kind: 'answer' }>): Outcome {
  const { chatId, response } = row;
  const held = sideGet<Question>(tx, chatId, 'q', response.requestId);
  if (!held) return 'ignored';
  if (JSON.stringify(held.response) === JSON.stringify(response)) return 'duplicate';
  sidePut(tx, chatId, 'q', response.requestId, { ...held, response });
  sideDel(tx, chatId, 'openq', response.requestId);
  return 'updated';
}

/** How far the host's log reaches: only for a chat the server already holds, and only past what it holds. */
function applyReach(tx: Tx, chatId: string, seq: number): Outcome {
  const top = maxSeq(tx, chatId);
  if (top < 0 || seq <= Math.max(top, sideGet<number>(tx, chatId, 'reach', '') ?? -1)) {
    return 'ignored';
  }
  sidePut(tx, chatId, 'reach', '', seq);
  return 'new';
}

function applyParent(tx: Tx, chatId: string, parent: string): Outcome {
  const held = sideGet<string>(tx, chatId, 'parent', '');
  if (held === parent) return 'duplicate';
  sidePut(tx, chatId, 'parent', '', parent);
  return held === undefined ? 'new' : 'updated';
}

function apply(tx: Tx, row: Row, blobDir: string): Outcome {
  switch (row.kind) {
    case 'event':
      return applyEvent(tx, row, blobDir);
    case 'turn':
      return applyTurn(tx, row.chatId, row.boundary);
    case 'question':
      return applyQuestion(tx, row);
    case 'answer':
      return applyAnswer(tx, row);
    case 'reach':
      return applyReach(tx, row.chatId, row.seq);
    case 'parent':
      return applyParent(tx, row.chatId, row.parent);
  }
}

export interface Applied {
  outcomes: Outcome[];
  /** Each chat's highest seq before these rows, so a live tail knows what it does not hold. */
  before: Record<string, number>;
}

/** Applies the rows in order, inside the transaction the caller holds. */
export function applyRows(tx: Tx, rows: Row[], blobDir: string): Applied {
  const before: Record<string, number> = {};
  const outcomes = rows.map((row) => {
    before[row.chatId] ??= maxSeq(tx, row.chatId);
    return apply(tx, row, blobDir);
  });
  return { outcomes, before };
}

export const RECORD_WRITE = defineOps('record', {
  /** Applies the rows in order. Used by the live path and by the importer alike. */
  apply: (tx, p: { rows: Row[]; blobDir: string }): Applied => applyRows(tx, p.rows, p.blobDir),
});
