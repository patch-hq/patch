// A chat's own Claude conversation file (spec/04 § History): one file under the
// chat's own config dir and resumed in place. Patch never edits
// it: no reseed, no stripping, nothing written into it.

import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  chatClaudeDir,
  chatTranscriptPath,
  createClaudeSessionStore,
  entriesSince,
  findTranscript,
  pointBefore,
  transcriptSize,
} from '../src/claudeSessionStore.js';
import { encodeFolder } from '../src/history.js';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'patch-claude-store-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A reply the model wrote — the store hands it back untouched. */
const REAL_REPLY = {
  role: 'assistant',
  model: 'claude-opus-5-5',
  usage: { input_tokens: 3, output_tokens: 2 },
  content: [{ type: 'text', text: 'hello' }],
};

const jl = (...es: object[]): string => es.map((e) => JSON.stringify(e)).join('\n') + '\n';
function mk() {
  const chatDir = join(tmp(), 'chats', 'c1');
  const store = createClaudeSessionStore({ folder: '/w', chatDir });
  return {
    chatDir,
    store,
    own: (s: string) => chatTranscriptPath(chatDir, '/w', s),
  };
}
const key = (sessionId: string) => ({ projectKey: 'p', sessionId });

describe('where to reopen a conversation without the messages refused at its end', () => {
  type Line = [uuid: string, type: string, more?: object];
  /** Entries in a line, each under the one before. */
  const line = (...es: Line[]) =>
    es.map(([uuid, type, more], i) => ({
      uuid,
      type,
      parentUuid: es[i - 1]?.[0] ?? null,
      ...more,
    }));
  const refusal = { isApiErrorMessage: true };
  const answered: Line[] = [
    ['u1', 'user'],
    ['a1', 'assistant'],
  ];

  it('is the last message before them, however many there are and whatever claude noted around them', () => {
    const entries = line(
      ...answered,
      ['s1', 'system'],
      ['u2', 'user'],
      ['x', 'attachment'],
      ['e2', 'assistant', refusal],
      ['m', 'user', { isMeta: true }],
      ['u3', 'user'],
      ['e3', 'assistant', refusal],
    );
    expect(pointBefore(entries, ['u2', 'u3'])).toBe('a1');
  });

  it('is nowhere when nothing came before them', () => {
    expect(pointBefore(line(['u1', 'user'], ['e1', 'assistant', refusal]), ['u1'])).toBeNull();
  });

  it('is not asked for when it does not end in them', () => {
    const entries = line(...answered, ['u2', 'user'], ['a2', 'assistant']);
    expect(pointBefore(entries, ['u2'])).toBeUndefined();
    expect(pointBefore(entries, ['never-taken'])).toBeUndefined();
    expect(pointBefore([], ['u2'])).toBeUndefined();
  });

  it('is not said to be nowhere when what came before them is missing', () => {
    const [, , refused, error] = line(...answered, ['u2', 'user'], ['e2', 'assistant', refusal]);
    expect(pointBefore([refused!, error!], ['u2'])).toBeUndefined();
  });

  it('looks past what a subagent wrote', () => {
    const entries = [
      ...line(...answered, ['u2', 'user'], ['e2', 'assistant', refusal]),
      { uuid: 'side', type: 'assistant', parentUuid: null, isSidechain: true },
    ];
    expect(pointBefore(entries, ['u2'])).toBe('a1');
  });
});

describe('the chat’s own conversation file', () => {
  it('lives under the chat’s own Claude config dir', () => {
    const { chatDir, own } = mk();
    expect(own('s1')).toBe(join(chatDir, 'claude', 'projects', encodeFolder('/w'), 's1.jsonl'));
    expect(chatClaudeDir(chatDir)).toBe(join(chatDir, 'claude'));
  });

  it('load returns null for a session that exists nowhere', async () => {
    const { store } = mk();
    expect(await store.load(key('never-seen'))).toBeNull();
  });
});

describe('a session held anywhere but the chat’s own dir', () => {
  it('is not read: the chat’s own dir is the only source', async () => {
    const { chatDir, store, own } = mk();
    mkdirSync(join(chatDir, 'native', 'claude'), { recursive: true });
    writeFileSync(
      join(chatDir, 'native', 'claude', 's1.jsonl'),
      jl({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }),
    );
    expect(findTranscript({ chatDir, folder: '/w', sessionId: 's1' })).toBeNull();
    await store.prepare();
    expect(existsSync(own('s1'))).toBe(false);
    expect(await store.load(key('s1'))).toBeNull();
  });
});

describe('Patch never edits the file', () => {
  it('prepare and load leave harness-written entries exactly as Claude Code wrote them', async () => {
    const { store, own } = mk();
    mkdirSync(join(own('s1'), '..'), { recursive: true });
    const written = jl(
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'do it' } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: REAL_REPLY },
      {
        type: 'assistant',
        uuid: 'a2',
        parentUuid: 'a1',
        message: {
          role: 'assistant',
          model: '<synthetic>',
          content: [{ type: 'text', text: 'No response requested.' }],
        },
      },
    );
    writeFileSync(own('s1'), written);
    await store.prepare();
    expect(readFileSync(own('s1'), 'utf8')).toBe(written);
    expect(existsSync(`${own('s1')}.stripped`)).toBe(false);
    const loaded = await store.load(key('s1'));
    expect(loaded?.map((e) => e.uuid)).toEqual(['u1', 'a1', 'a2']);
  });
});

describe('what Claude wrote after the host looked', () => {
  it('entriesSince returns only what was appended past a size', async () => {
    const { own } = mk();
    mkdirSync(join(own('s1'), '..'), { recursive: true });
    writeFileSync(own('s1'), jl({ type: 'user', uuid: 'u1' }));
    const size = transcriptSize(own('s1'));
    writeFileSync(own('s1'), jl({ type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'u2' }));
    expect(entriesSince(own('s1'), size).map((e) => e.uuid)).toEqual(['u2']);
    expect(entriesSince(join(own('s1'), 'nope'), 0)).toEqual([]);
  });
});
