// The roster, replayed from `chat-index.jsonl` into the database. The index is rewritten by compaction, so an
// offset into it means nothing later: it is read whole, once, with writes paused.

import { existsSync, statSync } from 'node:fs';
import type { Database } from '../db/database.js';
import { parsePersisted } from '../persisted-json.js';
import { Roster } from '../roster.js';
import { rootBranch, rootBranchId, type ChatSummary } from '@patch/wire';
import { IMPORT } from './ops.js';
import { IMPORT_VERIFY } from './read-ops.js';
import { readChunks } from './lines.js';

const BATCH = 500;
const PAGE = 1000;

export interface RosterImport {
  /** The chats the index leaves in the roster. */
  ids: Set<string>;
  /** Server-only chat status facts the roster has nowhere to keep; they are rebuilt as hosts attach. */
  facts: number;
}

/** An index from before every chat named its main branch has none on a chat that was never forked. */
const withRootBranch = (row: ChatSummary): ChatSummary =>
  row.activeBranchId
    ? row
    : {
        ...row,
        activeBranchId: rootBranchId(row.chatId),
        branches: [rootBranch(row.chatId, row.createdAt ?? row.lastUpdated)],
      };

/** Replaces the roster with the index's: one row per `c` line, gone at its `x` line. */
export async function importRoster(db: Database, indexPath: string): Promise<RosterImport> {
  while ((await db.write(IMPORT.clearChats, { n: PAGE })) > 0);
  const result: RosterImport = { ids: new Set(), facts: 0 };
  if (!existsSync(indexPath)) return result;
  const roster = new Roster(db);
  let queued: Promise<unknown>[] = [];
  for (const chunk of readChunks(indexPath, 0, statSync(indexPath).size)) {
    for (const line of chunk.text.split('\n')) {
      if (line === '') continue;
      const entry = parsePersisted(line) as { c?: ChatSummary; x?: string; f?: unknown };
      if (entry.c) {
        if (typeof entry.c.chatId !== 'string' || entry.c.chatId === '') {
          throw new Error(`the chat index holds a chat with no id: ${line.slice(0, 200)}`);
        }
        result.ids.add(entry.c.chatId);
        queued.push(roster.upsert(withRootBranch(entry.c)));
      } else if (typeof entry.x === 'string') {
        result.ids.delete(entry.x);
        queued.push(roster.remove(entry.x));
      } else if (entry.f !== undefined) {
        result.facts++;
      } else {
        throw new Error(`the chat index holds a line of no known kind: ${line.slice(0, 200)}`);
      }
      if (queued.length >= BATCH) {
        await Promise.all(queued);
        queued = [];
      }
    }
  }
  await Promise.all(queued);
  return result;
}

/** What differs between the roster the database holds and the one the index leaves. */
export async function rosterProblems(db: Database, ids: Set<string>): Promise<string[]> {
  const problems: string[] = [];
  let held = 0;
  for (let after = ''; ; ) {
    const page = JSON.parse(await db.read(IMPORT_VERIFY.chatIds, { after, n: PAGE })) as string[];
    for (const id of page) {
      held++;
      if (!ids.has(id)) problems.push(`roster: ${id} is in the database but not in the chat index`);
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1]!;
  }
  if (held !== ids.size) {
    problems.push(`roster: the database holds ${held} chats, the chat index leaves ${ids.size}`);
  }
  return problems;
}
