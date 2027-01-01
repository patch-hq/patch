import { describe, expect, it } from 'vitest';
import type { ChatMessageEvent } from '../../src/index.js';
import { senderOf, triggerLineOf } from '../../src/rows/index.js';

const message = (fields: Partial<ChatMessageEvent>): ChatMessageEvent => ({
  type: 'chat.message',
  chatId: 'c1',
  seq: 0,
  role: 'user',
  content: 'check CI',
  ...fields,
});

describe('senderOf', () => {
  it('tells the person, the chat’s agent and Patch’s own lines apart', () => {
    expect(senderOf(message({}))).toEqual({ kind: 'person' });
    expect(senderOf(message({ role: 'assistant' }))).toEqual({ kind: 'agent' });
    expect(senderOf(message({ role: 'system' }))).toEqual({ kind: 'patch' });
  });

  it('takes nothing from the text of a person’s message', () => {
    for (const content of ['[wake] hi', '[from Payments; chat 01X] hi', '2 chats finished.']) {
      expect(senderOf(message({ content }))).toEqual({ kind: 'person' });
    }
  });

  it('names the chat that sent a message, and an agent that came back', () => {
    const from = { chatId: '01X', title: 'Release notes' };
    const line = triggerLineOf({ from }, 'ready');
    expect(senderOf(message({ origin: 'machine', from, line }))).toEqual({ kind: 'chat', ...from });
    expect(
      senderOf(
        message({
          origin: 'machine',
          line: { type: 'agent_returned', title: 'Folk history', id: 'kid', reply: 'done' },
        }),
      ),
    ).toEqual({ kind: 'chat', chatId: 'kid', title: 'Folk history' });
  });

  it.each(['wake', 'watch', 'todo', 'finished_chats'] as const)('names a %s', (source) => {
    const line = triggerLineOf({ started: { type: 'trigger', source, detail: 'CI\nmore' } }, 'b');
    expect(senderOf(message({ origin: 'machine', line }))).toEqual({
      kind: 'patch',
      source,
      detail: 'CI',
    });
  });

  it('names a job and a panel by their own names', () => {
    expect(
      senderOf(
        message({ jobTrigger: true, line: triggerLineOf({ job: { name: 'Nightly' } }, 'b') }),
      ),
    ).toEqual({ kind: 'patch', source: 'job', detail: 'Nightly' });
    const line = triggerLineOf({ panel: { kind: 'view', viewId: 'v', name: 'Inbox' } }, 'b');
    expect(senderOf(message({ jobTrigger: true, panel: 'view', line }))).toEqual({
      kind: 'patch',
      source: 'view',
      detail: 'Inbox',
    });
  });

  it('keeps a button the person pressed as the person’s', () => {
    const line = { type: 'trigger', source: 'user_done', body: 'Done' } as const;
    expect(senderOf(message({ line }))).toEqual({ kind: 'person' });
  });

  it('reads a record from before lines from its typed fields', () => {
    expect(senderOf(message({ jobTrigger: true, origin: 'machine' }))).toEqual({
      kind: 'patch',
      source: 'job',
    });
    expect(senderOf(message({ origin: 'machine' }))).toEqual({
      kind: 'patch',
      source: 'automated',
    });
  });
});
