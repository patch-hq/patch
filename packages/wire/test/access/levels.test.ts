import { describe, expect, test } from 'vitest';
import { levelsOf, type Use } from '../../src/access/index.js';

const use = (request: string, subject: unknown) => [{ request, subject } as Use] as [Use];
const ask = { restricted: false, job: false };

describe('levelsOf', () => {
  test('a request of the patch group offers this chat and all agents', () => {
    const levels = levelsOf(use('chat.delete', { chat: 'c' }), ask);
    expect(levels.map((l) => l.level)).toEqual(['chat', 'all-agents']);
    expect(levels[0]).toEqual({
      level: 'chat',
      label: 'Let this chat control Patch',
      done: 'This chat can control Patch',
    });
  });

  test('a turn outside content started has no all-agents', () => {
    expect(
      levelsOf(use('chat.delete', { chat: 'c' }), { restricted: true, job: false }).map(
        (l) => l.level,
      ),
    ).toEqual(['chat']);
  });

  test('the job level is offered when the server says so', () => {
    expect(
      levelsOf(use('chat.delete', { chat: 'c' }), { restricted: true, job: true }).map(
        (l) => l.level,
      ),
    ).toEqual(['chat', 'job']);
  });

  test('the accounts group, and input to the Patch app, offer nothing', () => {
    expect(
      levelsOf(use('key.change', { key: 'k', change: 'c' }), { restricted: false, job: true }),
    ).toEqual([]);
    expect(levelsOf(use('screen.use', { computer: 'h', patch: true }), ask)).toEqual([]);
  });

  test('a host tool offers this chat alone, in the words of what its session allow covers', () => {
    const levels = levelsOf(use('tool.use', { tool: 'Linear: create issue' }), ask);
    expect(levels.map((l) => l.level)).toEqual(['chat']);
    expect(levels[0]?.label).toBe('Let this chat use Linear: create issue');
    expect(levelsOf(use('command.run', { tool: 'Bash' }), ask)[0]?.done).toBe(
      'This chat can use Bash',
    );
  });

  test('two requests that grant different things offer nothing', () => {
    const two = [
      { request: 'command.run', subject: { tool: 'Bash' } },
      { request: 'command.run', subject: { tool: 'Shell' } },
    ] as [Use, Use];
    expect(levelsOf(two, ask)).toEqual([]);
  });

  test('a request that needs several things offers levels only when they are of one group and all reach', () => {
    const mixed = [
      { request: 'chat.delete', subject: { chat: 'c' } },
      { request: 'key.change', subject: { key: 'k', change: 'c' } },
    ] as [Use, Use];
    expect(levelsOf(mixed, ask)).toEqual([]);
    const same = [
      { request: 'chat.delete', subject: { chat: 'c' } },
      { request: 'job.delete', subject: { job: 'j' } },
    ] as [Use, Use];
    expect(levelsOf(same, ask)).toHaveLength(2);
  });
});
