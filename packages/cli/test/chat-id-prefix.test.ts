// spec/17 § Commands: `<id>` accepts the full ULID or a unique prefix.
// 2026-09-29: `patch chats get 01M3N32N` 404'd while the full id worked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveChatId } from '../src/commands/chatId.js';
import { buildPath } from '@patch/wire/control';
import type { Transport } from '../src/transport/index.js';

const A = '01M3N32N9T7V75JCV7XHY9NRHM';
const B = '01M3N32NAAAAAAAAAAAAAAAAAA';
const C = '01M3N6CN87R4K73FD3PRWPN0RW';

process.env['PATCH_CHAT_BEARER'] = 'chat.caller-1.mac';

function fake(
  kind: 'uds' | 'rest',
  chats: string[],
  names: Record<string, string> = {},
  own: string[] = chats,
): Transport & { gets: string[] } {
  const gets: string[] = [];
  const answer = (from = chats) => ({
    chats: from.map((chatId) => ({ chatId, name: names[chatId] })),
  });
  const t = {
    kind,
    gets,
    async get<T>(path: string): Promise<T> {
      gets.push(path);
      return answer() as T;
    },
    async call(entry: Parameters<typeof buildPath>[0], input: Parameters<typeof buildPath>[1]) {
      const path = buildPath(entry, input);
      gets.push(path);
      return answer(path.includes('unasked=true') ? own : chats);
    },
    post: async () => {
      throw new Error('unused');
    },
    patch: async () => {
      throw new Error('unused');
    },
    delete: async () => {
      throw new Error('unused');
    },
  };
  return t as unknown as Transport & { gets: string[] };
}

test('a unique prefix resolves to the full id, archived chats included', async () => {
  const t = fake('uds', [A, C]);
  assert.equal(await resolveChatId(t, '01M3N32N'), A);
  assert.deepEqual(t.gets, ['/internal/chats?scope=all&unasked=true']);
});

test('every chat is asked for only when the chat’s own do not hold the prefix or name', async () => {
  const both = ['/internal/chats?scope=all&unasked=true', '/internal/chats?scope=all'];
  const byPrefix = fake('uds', [A, C], {}, [A]);
  assert.equal(await resolveChatId(byPrefix, '01M3N6CN'), C);
  assert.deepEqual(byPrefix.gets, both);
  const byName = fake('uds', [A, C], { [C]: 'Deploy watcher' }, [A]);
  assert.equal(await resolveChatId(byName, 'deploy watcher'), C);
  assert.deepEqual(byName.gets, both);
});

test('prefixes are case-insensitive and resolve over REST against the account list', async () => {
  const t = fake('rest', [A, C]);
  assert.equal(await resolveChatId(t, '01m3n6cn'), C);
  assert.deepEqual(t.gets, ['/api/chats?archived=include']);
});

test('a full id and a special thread id pass straight through without a lookup', async () => {
  const t = fake('uds', []);
  assert.equal(await resolveChatId(t, A), A);
  assert.equal(await resolveChatId(t, 'thread_manager'), 'thread_manager');
  assert.deepEqual(t.gets, []);
});

test('an ambiguous prefix is refused, naming every match', async () => {
  await assert.rejects(resolveChatId(fake('uds', [A, B, C]), '01M3N32N'), (err: Error) => {
    assert.match(err.message, /ambiguous/);
    assert.ok(err.message.includes(A) && err.message.includes(B));
    return true;
  });
});

test('a prefix nothing matches says so rather than 404ing on the prefix', async () => {
  await assert.rejects(resolveChatId(fake('uds', [C]), '01M3N32N'), /no chat on this account/);
});

test('a chat is found by its exact name, on any host', async () => {
  const t = fake('uds', [A, C], { [C]: 'Deploy watcher' });
  assert.equal(await resolveChatId(t, 'deploy watcher'), C);
});

test('a name two chats share is refused, naming both', async () => {
  await assert.rejects(
    resolveChatId(fake('uds', [A, C], { [A]: 'dup', [C]: 'dup' }), 'dup'),
    /ambiguous/,
  );
});

test('a job chat id is passed through without a lookup', async () => {
  const t = fake('uds', [A]);
  assert.equal(
    await resolveChatId(t, 'jobchat-j_01KZSAG4ZN-6j39Qrg'),
    'jobchat-j_01KZSAG4ZN-6j39Qrg',
  );
  assert.deepEqual(t.gets, []);
});

const U = '909ee53b-39be-4846-9f06-84857385b143';

test('a full UUID chat id passes straight through without a lookup', async () => {
  const t = fake('uds', []);
  assert.equal(await resolveChatId(t, U), U);
  assert.equal(await resolveChatId(t, U.toUpperCase()), U);
  assert.deepEqual(t.gets, []);
});

test('a UUID prefix resolves to the full id', async () => {
  const t = fake('uds', [A, U]);
  assert.equal(await resolveChatId(t, '909ee53b'), U);
  assert.equal(await resolveChatId(t, '909EE53B-39be'), U);
});
