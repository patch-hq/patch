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

  test("an agent's own tool offers this chat alone, in the words of the whole family it covers", () => {
    const levels = levelsOf(
      use('tool.use', { tool: 'Linear: create issue', server: 'Linear' }),
      ask,
    );
    expect(levels.map((l) => l.level)).toEqual(['chat']);
    expect(levels[0]?.label).toBe('Let this chat use Linear');
    const words = (request: 'command.run' | 'edit.file' | 'web.open', tool: string) =>
      levelsOf(use(request, { tool }), ask)[0];
    expect(words('command.run', 'Bash')?.label).toBe('Let this chat run commands');
    expect(words('command.run', 'Bash')?.done).toBe('This chat can run commands');
    expect(words('edit.file', 'NotebookEdit')?.done).toBe('This chat can change files');
    expect(words('web.open', 'WebSearch')?.done).toBe('This chat can open web pages');
  });

  test('the words do not name the tool that asked, so one request is the same level whatever asked', () => {
    expect(levelsOf(use('command.run', { tool: 'Bash' }), ask)).toEqual(
      levelsOf(use('command.run', { tool: 'shell' }), ask),
    );
  });

  test('two requests that grant different things offer nothing', () => {
    const two = [
      { request: 'command.run', subject: { tool: 'Bash' } },
      { request: 'edit.file', subject: { tool: 'Edit' } },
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
