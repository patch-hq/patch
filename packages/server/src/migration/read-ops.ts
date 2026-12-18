// What verification and the rollback export read: a chat's content summarised the same way from the database
// and from the old file, the database's own integrity check, and the roster and record in key order.

import { defineOps, defineStatements } from '../db/registry.js';
import { sideGet } from '../record-apply.js';
import { pad } from '../record-keys.js';
import { createHash } from 'node:crypto';
import { digestOf, fileDigests, SummaryBuilder, summaryOf, type Summary } from './lines.js';

const PAGE = 2000;

const S = defineStatements('importRead', {
  events: `SELECT seq, branch, body FROM events WHERE chat_id = :chatId AND seq > :after
    ORDER BY seq LIMIT :n`,
  nextChat: 'SELECT chat_id FROM events WHERE chat_id > :after ORDER BY chat_id LIMIT 1',
  chatIds: 'SELECT chat_id FROM chats WHERE chat_id > :after ORDER BY chat_id LIMIT :n',
  side: `SELECT kind, key, json FROM side
    WHERE chat_id = :chatId AND kind IN ('turn', 'q', 'reach', 'parent') ORDER BY kind, key`,
  integrity: 'PRAGMA integrity_check',
  baseline:
    'SELECT count, top, hash, side_hash AS sideHash FROM export_baseline WHERE chat_id = :chatId',
});

export interface ExportedEvent {
  seq: number;
  branch: string;
  body: string;
  ref: unknown;
}

export interface ExportedSide {
  kind: string;
  key: string;
  value: unknown;
}

export const IMPORT_VERIFY = defineOps('importVerify', {
  /** What the first `upTo` bytes of the old file hold for the chat. */
  scanFile: (_tx, p: { path: string; chatId: string; upTo: number }): Summary =>
    summaryOf(fileDigests(p.path, p.chatId, p.upTo)),

  /** What the database holds for the chat, summarised the way `scanFile` does. */
  summary: (tx, p: { chatId: string }): Summary => {
    const summary = new SummaryBuilder();
    for (let after = -1; ; ) {
      const page = tx.all(S.events, { chatId: p.chatId, after, n: PAGE });
      for (const r of page) summary.add(r.seq as number, digestOf(r.body as string));
      if (page.length < PAGE) return summary.result();
      after = page[page.length - 1]!.seq as number;
    }
  },

  /** `PRAGMA integrity_check`'s answer: `['ok']`, or what it found. */
  integrity: (tx): string[] => tx.all(S.integrity).map((r) => String(r.integrity_check)),

  /** The roster's chat ids after `after`. */
  chatIds: (tx, p: { after: string; n: number }): string[] =>
    tx.all(S.chatIds, p).map((r) => r.chat_id as string),

  /** The first chat after `after` that has events, or null. */
  nextChat: (tx, p: { after: string }): string | null =>
    (tx.get(S.nextChat, p)?.chat_id as string | undefined) ?? null,

  events: (tx, p: { chatId: string; after: number }): ExportedEvent[] =>
    tx.all(S.events, { ...p, n: PAGE }).map((r) => ({
      seq: r.seq as number,
      branch: r.branch as string,
      body: r.body as string,
      ref: sideGet(tx, p.chatId, 'ref', pad(r.seq as number)) ?? null,
    })),

  /** A hash of the side records the old files hold lines for, in key order. */
  sideHash: (tx, p: { chatId: string }): string => {
    const hash = createHash('sha256');
    for (const r of tx.all(S.side, p)) hash.update(`${r.kind}\0${r.key}\0${r.json}\n`);
    return hash.digest('hex');
  },

  /** What the chat held when the old files last matched it, or null if nothing was noted. */
  baseline: (tx, p: { chatId: string }): Baseline | null => {
    const r = tx.get(S.baseline, p);
    return r === undefined
      ? null
      : {
          count: r.count as number,
          top: r.top as number,
          hash: r.hash as string,
          sideHash: r.sideHash as string,
        };
  },

  /** The side records a chat's old file holds lines for. */
  side: (tx, p: { chatId: string }): ExportedSide[] =>
    tx.all(S.side, p).map((r) => ({
      kind: r.kind as string,
      key: r.key as string,
      value: JSON.parse(r.json as string),
    })),
});

export interface Baseline extends Summary {
  sideHash: string;
}

export const EXPORT_PAGE = PAGE;
