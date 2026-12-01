// An outbox held in memory, for tests that build a server link but are not
// about what the outbox keeps on disk.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InboxCursor } from '../../src/inboxCursor.js';
import { Outbox } from '../../src/outbox.js';

export function memoryOutbox(): Outbox {
  const files = new Map<string, string>();
  return new Outbox({
    path: '/memory/outbox.jsonl',
    logger: pino({ level: 'silent' }),
    fs: {
      existsSync: (p) => files.has(String(p)),
      readFileSync: ((p: string) => files.get(String(p)) ?? '') as never,
      openSync: ((p: string) => {
        if (!files.has(String(p))) files.set(String(p), '');
        return String(p);
      }) as never,
      writeSync: ((fd: string, data: string) => {
        files.set(fd, (files.get(fd) ?? '') + String(data));
      }) as never,
      fsyncSync: (() => undefined) as never,
      closeSync: (() => undefined) as never,
      writeFileSync: (p, data) => {
        files.set(String(p), String(data));
      },
      renameSync: (from, to) => {
        files.set(String(to), files.get(String(from)) ?? '');
        files.delete(String(from));
      },
      mkdirSync: (() => undefined) as never,
    },
  });
}

/** An inbox cursor on a throwaway folder. */
export function memoryInbox(): InboxCursor {
  return new InboxCursor(join(mkdtempSync(join(tmpdir(), 'patch-inbox-')), 'inbox.json'));
}
