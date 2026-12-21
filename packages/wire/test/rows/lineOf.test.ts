import { describe, expect, it } from 'vitest';
import { decode, type ChatMessageEvent, type SystemLine } from '../../src/index.js';
import { lineOf, triggerLineOf } from '../../src/rows/index.js';

const msg = (over: Partial<ChatMessageEvent> & Pick<ChatMessageEvent, 'role' | 'content'>) =>
  ({ type: 'chat.message', chatId: 'c', seq: 1, ...over }) as ChatMessageEvent;

describe('lineOf', () => {
  it('is the line the record carries, and nothing for a person or the agent', () => {
    const line: SystemLine = { type: 'notice', text: 'x' };
    expect(lineOf(msg({ role: 'system', content: 'x', line }))).toEqual(line);
    expect(lineOf(msg({ role: 'user', content: 'hi' }))).toBeNull();
    expect(lineOf(msg({ role: 'assistant', content: 'hello' }))).toBeNull();
  });

  describe('triggerLineOf', () => {
    it('names a job by what its sender stamped, with the request it carried', () => {
      const event = { payload: { n: 1 } };
      expect(triggerLineOf({ job: { name: 'Nightly', event } }, 'go')).toEqual({
        type: 'trigger',
        source: 'job',
        detail: 'Nightly',
        event,
        body: 'go',
      });
    });

    it('is nothing for a job fire that says nothing of itself, and for no trigger at all', () => {
      expect(triggerLineOf({ job: {} }, 'go')).toBeUndefined();
      expect(triggerLineOf({}, 'go')).toBeUndefined();
    });

    it('names a hook by its hooks and a goal by its reason and step', () => {
      const hooks = [{ hookId: 'h1', hookName: 'lint' }];
      expect(triggerLineOf({ hookTrigger: { hooks } }, 'b')).toMatchObject({
        source: 'hook',
        detail: 'lint',
      });
      expect(triggerLineOf({ goalTrigger: { reason: 'r', kind: 'question' } }, 'b')).toMatchObject({
        source: 'goal',
        detail: 'r',
        step: 'question',
      });
    });
  });
});

describe('a line type this build does not know', () => {
  it('still parses the message, with no line', () => {
    const wire = {
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'system',
      content: 'Something a newer host said',
      line: { type: 'from_the_future', detail: 'x' },
    };
    const parsed = decode(JSON.stringify(wire));
    expect(parsed.type).toBe('chat.message');
    const message = parsed as ChatMessageEvent;
    expect(message.line).toBeUndefined();
    expect(lineOf(message)).toBeNull();
  });
});
