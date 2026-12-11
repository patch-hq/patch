// The search index (spec/03 § Chat search): derived from the chat record files,
// written only by `advance`, and rebuilt when it cannot be trusted.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatSearchIndex } from '../src/chat-search-index.js';
import { MAX_INDEXED_CHARS } from '../src/record-message.js';

const line = (seq: number, content: string, role = 'user') =>
  `${JSON.stringify({ type: 'chat.message', chatId: 'c', seq, role, content, createdAt: 10 + seq })}\n`;

describe('ChatSearchIndex', () => {
  let dir: string;
  const logger = { warn: vi.fn() };
  const open = () =>
    new ChatSearchIndex({
      dbPath: join(dir, 'index.db'),
      pathOf: (id) => join(dir, `${id}.jsonl`),
      logger,
    });
  const file = (id = 'c') => join(dir, `${id}.jsonl`);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-index-'));
    logger.warn.mockClear();
  });

  it('takes in what a file gains, and only that', () => {
    const index = open();
    writeFileSync(file(), line(0, 'the boiler broke'));
    index.advance('c');
    appendFileSync(file(), line(1, 'a boiler engineer came', 'assistant') + '{"turn":{}}\n');
    index.advance('c');
    expect(index.matches(['boiler']).get('c')).toEqual({ count: 2, newestSeq: 1 });
    expect(index.message('c', 1)).toEqual({
      seq: 1,
      role: 'assistant',
      text: 'a boiler engineer came',
      createdAt: 11,
    });
    expect(index.messageCount('c')).toBe(2);
  });

  it('matches a fragment inside a word, case-insensitively, across a line break, every term required', () => {
    const index = open();
    writeFileSync(file(), line(0, 'Replace the BOILER\nvalve today'));
    index.advance('c');
    expect(index.matches(['oile']).has('c')).toBe(true);
    expect(index.matches(['boiler valve']).has('c')).toBe(true);
    expect(index.matches(['boiler', 'valve']).has('c')).toBe(true);
    expect(index.matches(['boiler', 'tomorrow']).has('c')).toBe(false);
    expect(index.matches(['"quoted']).has('c')).toBe(false);
  });

  it('matches no message when any term is under three characters', () => {
    const index = open();
    writeFileSync(file(), line(0, 'an ox in the garden'));
    index.advance('c');
    expect(index.matches(['ox']).size).toBe(0);
    expect(index.matches(['garden', 'ox']).size).toBe(0);
  });

  it('lets a later line at a seq replace the message, and delete it when it goes empty', () => {
    const index = open();
    writeFileSync(file(), line(0, 'first draft'));
    index.advance('c');
    appendFileSync(file(), line(0, 'second draft'));
    index.advance('c');
    expect(index.matches(['first']).size).toBe(0);
    expect(index.matches(['second']).get('c')?.count).toBe(1);
    appendFileSync(file(), line(0, ''));
    index.advance('c');
    expect(index.messageCount('c')).toBe(0);
    expect(index.matches(['second']).size).toBe(0);
  });

  it('ignores a torn last line until its newline lands, and a line that is not JSON', () => {
    const index = open();
    const second = line(1, 'second message');
    writeFileSync(
      file(),
      line(0, 'first message') + 'not json "chat.message"\n' + second.slice(0, 20),
    );
    index.advance('c');
    expect(index.messageCount('c')).toBe(1);
    appendFileSync(file(), second.slice(20));
    index.advance('c');
    expect(index.messageCount('c')).toBe(2);
  });

  it('keeps only the first 20,000 characters of a message', () => {
    const index = open();
    writeFileSync(file(), line(0, `${'a'.repeat(MAX_INDEXED_CHARS)}zebra`));
    index.advance('c');
    expect(index.matches(['zebra']).size).toBe(0);
    expect(index.matches(['aaa']).size).toBe(1);
  });

  it('starts a chat afresh when its file is smaller than what was taken in', () => {
    const index = open();
    writeFileSync(file(), line(0, 'long original message text'));
    index.advance('c');
    writeFileSync(file(), line(0, 'new'));
    index.advance('c');
    expect(index.matches(['original']).size).toBe(0);
    expect(index.messageCount('c')).toBe(1);
  });

  it('resumes after a restart without reading again what it holds, and finishes a file left half taken', () => {
    const first = open();
    writeFileSync(file(), line(0, 'before restart'));
    first.advance('c');
    first.close();
    appendFileSync(file(), line(1, 'while it was down'));
    const second = open();
    expect(second.matches(['before']).size).toBe(1);
    second.advance('c');
    expect(second.matches(['while']).size).toBe(1);
    expect(second.indexedChats()).toEqual(new Set(['c']));
  });

  it('catches up in the order given and reports progress while it runs', async () => {
    const index = open();
    for (const id of ['a', 'b', 'c'])
      writeFileSync(file(id), line(0, `hello ${id}`).replace('"c"', `"${id}"`));
    const seen: unknown[] = [];
    const done = index.catchUp(['b', 'a', 'c']);
    seen.push(index.indexing);
    await done;
    expect(seen).toEqual([{ chatsDone: 0, chatsTotal: 3 }]);
    expect(index.indexing).toBeNull();
    expect([...index.matches(['hello']).keys()].sort()).toEqual(['a', 'b', 'c']);
  });

  it('deletes and rebuilds an index of another version or a damaged file, loudly', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file(), line(0, 'kept in the record'));
    const stale = open();
    stale.advance('c');
    stale.close();
    writeFileSync(join(dir, 'index.db'), 'this is not a database');
    const rebuilt = open();
    expect(logger.warn).toHaveBeenCalled();
    expect(rebuilt.matches(['record']).size).toBe(0);
    rebuilt.advance('c');
    expect(rebuilt.matches(['record']).size).toBe(1);
    rmSync(join(dir, 'index.db'));
  });
});
