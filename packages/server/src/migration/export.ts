// The way back: writes what the database holds that the old files do not, as lines they load. Run it against a
// stopped server, then start the old build. Each chat is compared with what it held when the files last matched
// it (the cutover, or the last export), so a chat that has not changed is not opened and one that has is written
// once: running the export twice writes nothing the second time. A chat that changed has its side records
// written again whole; loading them is idempotent.

import { appendFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from '../db/database.js';
import { digestOf, fileDigests, fileStem } from './lines.js';
import { IMPORT } from './ops.js';
import {
  EXPORT_PAGE,
  IMPORT_VERIFY,
  type Baseline,
  type ExportedEvent,
  type ExportedSide,
} from './read-ops.js';
import type { Summary } from './lines.js';

export interface Exported {
  /** Chats looked at. */
  chats: number;
  /** Chats that had changed since the files last matched, and were written. */
  changed: number;
  events: number;
  sideRecords: number;
}

type Turn = { started?: unknown; ended?: unknown };
type Question = { request: unknown; response?: unknown; branchId?: string };

/** The line the old store wrote for an event: the entry with its provider id and branch. */
export function eventLine(e: ExportedEvent): string {
  return JSON.stringify({
    ...(JSON.parse(e.body) as object),
    ...(e.ref === null ? {} : { nativeRef: e.ref }),
    ...(e.branch === '' ? {} : { branchId: e.branch }),
  });
}

/** The old store's lines for one side record. */
export function sideLines({ kind, value }: ExportedSide): string[] {
  switch (kind) {
    case 'turn': {
      const { started, ended } = value as Turn;
      return [started, ended]
        .filter((b) => b !== undefined)
        .map((turn) => JSON.stringify({ turn }));
    }
    case 'q': {
      const { request, response, branchId } = value as Question;
      return [
        JSON.stringify({ question: request, ...(branchId === undefined ? {} : { branchId }) }),
        ...(response === undefined ? [] : [JSON.stringify({ answer: response })]),
      ];
    }
    case 'reach':
      return [JSON.stringify({ reach: value })];
    default:
      return [JSON.stringify({ parent: value })];
  }
}

async function read<T>(
  db: Database,
  op: Parameters<Database['read']>[0],
  args: unknown,
): Promise<T> {
  return JSON.parse(await db.read(op, args as never)) as T;
}

async function exportChat(db: Database, logDir: string, chatId: string): Promise<[number, number]> {
  const [baseline, now, sideHash] = await Promise.all([
    read<Baseline | null>(db, IMPORT_VERIFY.baseline, { chatId }),
    read<Summary>(db, IMPORT_VERIFY.summary, { chatId }),
    read<string>(db, IMPORT_VERIFY.sideHash, { chatId }),
  ]);
  const eventsChanged =
    baseline === null ||
    baseline.count !== now.count ||
    baseline.top !== now.top ||
    baseline.hash !== now.hash;
  const sideChanged = baseline === null || baseline.sideHash !== sideHash;
  if (!eventsChanged && !sideChanged) return [-1, 0];
  const path = join(logDir, `${fileStem(chatId)}.jsonl`);
  const lines: string[] = [];
  let events = 0;
  if (eventsChanged) {
    const held = existsSync(path) ? fileDigests(path, chatId, statSync(path).size) : new Map();
    for (let after = -1; ; ) {
      const page = await read<ExportedEvent[]>(db, IMPORT_VERIFY.events, { chatId, after });
      for (const e of page) {
        if (held.get(e.seq) === digestOf(e.body)) continue;
        lines.push(eventLine(e));
        events++;
      }
      if (page.length < EXPORT_PAGE) break;
      after = page[page.length - 1]!.seq;
    }
  }
  let sideRecords = 0;
  if (sideChanged) {
    const side = await read<ExportedSide[]>(db, IMPORT_VERIFY.side, { chatId });
    for (const record of side) lines.push(...sideLines(record));
    sideRecords = side.length;
  }
  if (lines.length > 0) appendFileSync(path, lines.join('\n') + '\n');
  await db.write(IMPORT.baseline, {
    chatId,
    count: now.count,
    top: now.top,
    hash: now.hash,
    sideHash,
  });
  return [events, sideRecords];
}

export async function exportJsonl(db: Database, logDir: string): Promise<Exported> {
  const done: Exported = { chats: 0, changed: 0, events: 0, sideRecords: 0 };
  for (let after = ''; ; ) {
    const chatId = await read<string | null>(db, IMPORT_VERIFY.nextChat, { after });
    if (chatId === null) return done;
    const [events, sideRecords] = await exportChat(db, logDir, chatId);
    done.chats++;
    if (events >= 0) {
      done.changed++;
      done.events += events;
      done.sideRecords += sideRecords;
    }
    after = chatId;
  }
}
