import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { Database } from '../../src/db/database.js';
import { Migration, type CutoverHooks } from '../../src/migration/migration.js';
import { MIGRATION_MODULES } from '../../src/migration/modules.js';
import { migratedDb, useTempDir } from '../db/helpers.js';

export const dir = useTempDir();
const open: Database[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.close()));
});

export const account = () => dir.file('account');
export const logDir = () => join(account(), 'chat-logs');
export const dbPath = () => join(account(), 'patch.db');

export async function openAccountDb(onBatch?: (size: number) => void): Promise<Database> {
  mkdirSync(logDir(), { recursive: true });
  migratedDb(dbPath()).close();
  const db = await Database.open({
    path: dbPath(),
    modules: MIGRATION_MODULES,
    ...(onBatch ? { onBatch } : {}),
    onFatal: (e) => {
      throw e;
    },
  });
  open.push(db);
  return db;
}

export const event = (chatId: string, seq: number, over: Record<string, unknown> = {}) => ({
  type: 'chat.message',
  chatId,
  role: seq % 2 ? 'assistant' : 'user',
  content: `message ${seq} of ${chatId}`,
  seq,
  createdAt: 1000 + seq,
  ...over,
});

export const lines = (...entries: unknown[]) =>
  entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n';

export function chatFile(chatId: string, ...entries: unknown[]): void {
  writeFileSync(join(logDir(), `${chatId}.jsonl`), lines(...entries));
}

export function growChat(chatId: string, ...entries: unknown[]): void {
  appendFileSync(join(logDir(), `${chatId}.jsonl`), lines(...entries));
}

export const messages = (chatId: string, count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => event(chatId, from + i));

export function hooks(over: Partial<CutoverHooks> = {}) {
  const calls = {
    pause: vi.fn(async () => undefined),
    commit: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
  };
  return { ...calls, ...over } as CutoverHooks & typeof calls;
}

export const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

export function migration(db: Database, h: CutoverHooks, log = logger()) {
  return new Migration({ db, accountDir: account(), logger: log as never, hooks: h });
}
