import { describe, expect, test } from 'vitest';
import { cardOf, type Use } from '../../src/access/index.js';
import { requestView } from '../../src/request-view.js';

const names = {
  chat: (id: string) => id,
  computer: (id: string) => id,
  account: (id: string) => id,
};

describe('requestView with a request for agent access', () => {
  test("a request of Patch's own is its card's details", () => {
    const access = cardOf(
      [{ request: 'chat.delete', subject: { chat: 'Checkout' } } as Use],
      names,
    );
    const view = requestView({ tool: 'patch', args: { ignored: true }, access });
    expect(view.tool).toBe('Delete a chat');
    expect(view.details).toEqual([{ label: 'Chat', value: 'Checkout', kind: 'text' }]);
    expect(requestView({ tool: 'patch', access }, { answered: true }).details).toEqual([]);
  });

  test("an agent's own tool is titled by its card and shows everything it was given, however much", () => {
    const access = cardOf([{ request: 'edit.file', subject: { tool: 'Write' } } as Use], names);
    const content = 'x'.repeat(50_000);
    const given = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`arg${i}`, i]));
    const view = requestView({
      tool: 'Write',
      args: { file_path: '/a/b.ts', content, ...given },
      access,
    });
    expect(view.tool).toBe('Change a file');
    expect(view.details.find((d) => d.kind === 'diff')?.value.length).toBeGreaterThan(50_000);
    expect(view.details.filter((d) => d.given)).toHaveLength(13);
  });

  test('a request with no card is drawn as before', () => {
    expect(requestView({ tool: 'Bash', args: { command: 'ls' } }).tool).toBe('Bash');
  });
});
