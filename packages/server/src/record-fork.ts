// What a fork needs to know about a track (spec/04 § Forking), read without reading the track: the entry
// forked at, the nearest earlier entry on the track that carries a provider id, and, only when there is none,
// whether the provider ever answered. The rule that turns these into a fork point is the wire's own.

import type { NativeRef } from '@patch/wire';
import { defineOps, defineStatements } from './db/registry.js';
import { sideGet } from './record-apply.js';
import { pad } from './record-keys.js';
import { IN_TRACK, params, type TrackWhere } from './record-read.js';

const S = defineStatements('record.fork', {
  target: `SELECT body FROM events WHERE chat_id = :chatId AND seq = :seq AND ${IN_TRACK}`,
  anyEntry: `SELECT seq FROM events WHERE chat_id = :chatId AND ${IN_TRACK} LIMIT 1`,
  refsBefore: `SELECT key, json FROM side
    WHERE chat_id = :chatId AND kind = 'ref' AND key < :key ORDER BY key DESC LIMIT 50`,
  onTrack: `SELECT seq FROM events WHERE chat_id = :chatId AND seq = :seq AND ${IN_TRACK}`,
  outputBefore: `SELECT seq FROM events
    WHERE chat_id = :chatId AND type = :type AND seq < :seq AND ${IN_TRACK} LIMIT 1`,
  answerBefore: `SELECT seq FROM events
    WHERE chat_id = :chatId AND type = 'chat.message' AND seq < :seq AND ${IN_TRACK}
      AND json_extract(body, '$.role') = 'assistant' LIMIT 1`,
});

export interface ForkContext {
  /** The entry forked at; null when the track has no entry at that seq. */
  target: { type: string; role?: string; ref: NativeRef | null } | null;
  /** Whether the track has any entry at all. */
  anyEntry: boolean;
  /** The nearest earlier entry on the track with a provider id. */
  nearest: NativeRef | null;
  /** Whether a tool call, tool result or assistant message comes before the target, when no entry above has an id. */
  hadOutput: boolean;
}

export const RECORD_FORK = defineOps('record.fork', {
  context: (tx, p: { chatId: string; seq: number; track: TrackWhere | null }): ForkContext => {
    const at = { chatId: p.chatId, ...params(p.track) };
    const row = tx.get(S.target, { ...at, seq: p.seq });
    const anyEntry = row !== undefined || tx.get(S.anyEntry, at) !== undefined;
    if (row === undefined) return { target: null, anyEntry, nearest: null, hadOutput: false };
    const { type, role } = JSON.parse(row.body as string) as { type: string; role?: string };
    const target = {
      type,
      ...(role !== undefined ? { role } : {}),
      ref: sideGet<NativeRef>(tx, p.chatId, 'ref', pad(p.seq)) ?? null,
    };
    let nearest: NativeRef | null = null;
    for (let key = pad(p.seq); nearest === null; ) {
      const refs = tx.all(S.refsBefore, { chatId: p.chatId, key });
      for (const r of refs) {
        const seq = Number(r.key) - 1;
        if (tx.get(S.onTrack, { ...at, seq }) === undefined) continue;
        nearest = JSON.parse(r.json as string) as NativeRef;
        break;
      }
      if (refs.length < 50) break;
      key = refs[refs.length - 1]!.key as string;
    }
    const before = { ...at, seq: p.seq };
    const hadOutput =
      nearest === null &&
      (tx.get(S.outputBefore, { ...before, type: 'chat.tool_call' }) !== undefined ||
        tx.get(S.outputBefore, { ...before, type: 'chat.tool_result' }) !== undefined ||
        tx.get(S.answerBefore, before) !== undefined);
    return { target, anyEntry, nearest, hadOutput };
  },
});
