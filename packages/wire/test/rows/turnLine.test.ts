import { describe, expect, it } from 'vitest';
import { userTurnLine } from '../../src/rows/index.js';

describe('userTurnLine', () => {
  it.each([
    ['[wake] check CI', 'wake', 'check CI'],
    ['[watch] 1 chat changed', 'watch', '1 chat changed'],
    ['[todo] item', 'todo', 'item'],
    ['The user says they have done this: x', 'user_done', 'x'],
    ['Rejected: not now', 'user_rejected', 'not now'],
    [
      '2 chats finished in the last 30 min.',
      'finished_chats',
      '2 chats finished in the last 30 min.',
    ],
  ])('names a machine turn that starts "%s"', (content, source, detail) => {
    expect(userTurnLine({ content, origin: 'machine' })).toEqual({
      type: 'trigger',
      source,
      detail,
      body: content,
    });
  });

  it('is an automated trigger for a machine turn with no tag, and a job one for a job fire', () => {
    expect(userTurnLine({ content: 'hello', origin: 'machine' })).toMatchObject({
      source: 'automated',
    });
    expect(userTurnLine({ content: 'run it', jobTrigger: true })).toMatchObject({ source: 'job' });
  });

  it('is nothing for a person’s message or another chat’s message', () => {
    expect(userTurnLine({ content: '[wake] hi', origin: 'user' })).toBeNull();
    expect(userTurnLine({ content: 'hi' })).toBeNull();
    expect(
      userTurnLine({ content: '[from Release notes; chat 01X] ready', origin: 'machine' }),
    ).toBeNull();
  });
});
