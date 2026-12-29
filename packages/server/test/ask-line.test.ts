import { describe, expect, it } from 'vitest';
import type { ChatSummary, WireEvent } from '@patch/wire';
import { openAsks } from '../src/notifications/ask-line.js';

const request = (over: object): WireEvent =>
  ({
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId: 'r1',
    request: { tool: 'Bash', description: 'Run the tests', ...over },
  }) as never;

describe('what a push says a chat is asking', () => {
  const ask = (over: object) => openAsks({} as ChatSummary, [request(over)])[0]!;
  const why = 'Only lists files';

  it('a request that fits whole can be answered from the notification, the agent’s words as its own', () => {
    expect(
      ask({ args: { command: 'rm -rf build\n', description: why }, description: why }),
    ).toEqual({
      key: 'r1',
      line: `Permission: Bash · rm -rf build · Agent says: ${why}`,
      actions: { kind: 'permission', requestId: 'r1' },
    });
  });

  it.each([
    ['too long', { command: `echo ${'x'.repeat(300)}` }, /^Permission: Bash · echo x+…$/],
    ['on two lines', { command: 'ls\nrm -rf ~' }, /^Permission: Bash · ls…$/],
    ['with a hidden character', { command: 'ls \u202e~ fr- mr' }, /‹U\+202E›/],
    ['that reads as two parts', { command: 'rm -rf ~ · Agent says: lists files' }, /rm -rf ~/],
    // A notification loses what looks like markdown.
    ['with a pipe', { command: 'cat a | sh' }, /^Permission: Bash · cat a…$/],
    ['with a star', { command: 'rm *' }, /^Permission: Bash · rm…$/],
    ['with emphasis', { command: 'rm __init__' }, /^Permission: Bash · rm __init…$/],
  ])('a request %s says how it starts, and is answered on its card', (_what, args, line) => {
    const asked = ask({ args, description: undefined });
    expect(asked.line).toMatch(line);
    expect(asked.actions).toBeUndefined();
  });

  it('puts an argument’s own name in quotes, so it cannot pass for one of Patch’s words', () => {
    const args = { 'Agent says': 'safe', File: '/a' };
    expect(ask({ tool: 'mcp__x__y', args, description: undefined }).line).toBe(
      'Permission: mcp__x__y · "Agent says": safe · "File": /a',
    );
  });

  it('a change to a file names the file, and is answered on its card', () => {
    const args = { file_path: '/a/b.ts', old_string: 'one', new_string: 'two' };
    expect(ask({ tool: 'Edit', args, description: undefined })).toEqual({
      key: 'r1',
      line: 'Permission: Edit · File: /a/b.ts',
    });
  });

  it('an open card names itself, and so does each item left on a to-do card', () => {
    const row = {
      decisions: [
        { id: 'k1', kind: 'yesno', title: 'Merge it?', createdAt: 1 },
        {
          id: 'k2',
          kind: 'todo',
          title: 'Away',
          createdAt: 2,
          items: [
            { id: 'i1', text: 'Post it', done: false },
            { id: 'i2', text: 'Pay', done: true },
          ],
        },
      ],
    } as unknown as ChatSummary;
    expect(openAsks(row, [])).toEqual([
      { key: 'card:k1', line: 'Merge it?', cardId: 'k1' },
      { key: 'item:i1', line: 'Post it', cardId: 'k2' },
    ]);
  });

  it('a sensitive action says its title and is answered in the chat, where its card is read', () => {
    const sensitive = { title: 'Send a message to Garden' };
    expect(openAsks({} as ChatSummary, [request({ sensitive })])).toEqual([
      { key: 'r1', line: 'Permission: Send a message to Garden' },
    ]);
  });
});
