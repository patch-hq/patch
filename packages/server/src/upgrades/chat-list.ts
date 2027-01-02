// The chat list was `chat-index.jsonl`, and before that `chat-registry.json`; it is in the database. A chat the
// database has already is left: it has moved on since the file was written.

import { createReadStream, existsSync, readFileSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { rootBranch, rootBranchId, type ChatSummary } from '@patch/wire';
import { openStore } from '../store.js';
import { withHostNames } from './host-names.js';
import { isRecord } from './saved-json.js';
import type { Upgrade } from './index.js';

const TOGETHER = 500;

/** The last row the file holds of each chat still in it. */
async function readChats(accountDir: string): Promise<Map<string, ChatSummary>> {
  const chats = new Map<string, ChatSummary>();
  const index = join(accountDir, 'chat-index.jsonl');
  const older = join(accountDir, 'chat-registry.json');
  if (existsSync(index)) {
    for await (const line of createInterface({ input: createReadStream(index) })) {
      let entry: { c?: ChatSummary; x?: string };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        // A line half written when the server stopped.
        continue;
      }
      if (entry.c?.chatId) chats.set(entry.c.chatId, entry.c);
      else if (entry.x !== undefined) chats.delete(entry.x);
    }
  } else if (existsSync(older)) {
    const saved = JSON.parse(readFileSync(older, 'utf8')) as { chats?: ChatSummary[] };
    for (const chat of saved.chats ?? []) chats.set(chat.chatId, chat);
  }
  return chats;
}

/** Before every chat named its main branch, one that was never forked had none. */
const withRootBranch = (row: ChatSummary): ChatSummary =>
  row.activeBranchId
    ? row
    : {
        ...row,
        activeBranchId: rootBranchId(row.chatId),
        branches: [rootBranch(row.chatId, row.createdAt ?? row.lastUpdated)],
      };

export const chatList: Upgrade = {
  name: 'the chat list is in the database',
  async run({ accountDir, logger }) {
    const chats = [...(await readChats(accountDir())).values()].filter((c) => isRecord(c));
    if (chats.length === 0) return;
    const { roster, close } = await openStore({ accountDir: accountDir(), logger });
    try {
      for (let i = 0; i < chats.length; i += TOGETHER) {
        await Promise.all(
          chats.slice(i, i + TOGETHER).map(async (chat) => {
            if ((await roster.get(chat.chatId)) !== undefined) return;
            await roster.upsert(withRootBranch(withHostNames(chat) as ChatSummary));
          }),
        );
      }
    } finally {
      await close();
    }
    rmSync(join(accountDir(), 'chat-registry.json'), { force: true });
  },
};
