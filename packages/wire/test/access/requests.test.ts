import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { cardOf, REQUESTS, REQUEST_IDS, type Use } from '../../src/access/index.js';

// Every request, with a subject that is valid for it. A request added to the list and not here fails the first test.
const SUBJECTS: Record<string, unknown> = {
  'command.run': { tool: 'Bash' },
  'edit.file': { tool: 'Edit' },
  'web.open': { tool: 'WebFetch' },
  'tool.use': { tool: 'Linear: create issue', server: 'Linear' },
  'plan.start': {},
  'folder.trust': {},
  'screen.use': { computer: 'h1', change: 'Click' },
  'browser.use': { computer: 'h1', site: 'github.com', turn: 't1' },
  'device.phone': { does: 'Opens Maps' },
  'device.speak': { device: 'Kitchen', says: 'Hi' },
  'device.show': { screen: 'TV', shows: 'Menu' },
  'browser.signins': { computer: 'h1', op: 'get', sites: 'all' },
  'chats.see': { what: 'chats' },
  'chat.read': { chat: 'c1', what: 'history' },
  'chat.send': { chat: 'c1', text: 'hi' },
  'chat.start': { kind: 'chat', prompt: 'p' },
  'chat.change': { chat: 'c1', change: 'Archive it' },
  'chat.stop': { chat: 'c1' },
  'chat.delete': { chat: 'c1' },
  'call.move': { fromChat: 'c1', toChat: 'c2' },
  'call.change': { chat: 'c1', change: 'End it' },
  'page.share': { chat: 'c1', page: 'Menu' },
  'template.change': { template: 't', saved: 'now', change: 'Replace it' },
  'jobs.see': { what: 'Every job' },
  'job.create': { name: 'n' },
  'job.change': { job: 'j', change: 'Turn it off' },
  'job.run': { job: 'j' },
  'job.delete': { job: 'j' },
  'webhook.see': { what: 'The last 20 requests' },
  'webhook.change': { change: 'Turn it off' },
  'webhook.wake': { target: 'GitHub' },
  'webhook.secret': { webhook: 'Todoist' },
  'computers.see': { what: 'Computers and settings' },
  'file.read': { computer: 'h1', path: '/a' },
  'file.write': { computer: 'h1', path: '/a', content: 'x' },
  'file.delete': { computer: 'h1', path: '/a' },
  'computer.change': { computer: 'h1', change: 'Rename it' },
  'computer.update': { computer: 'h1' },
  'computer.stop': { computer: 'h1' },
  'history.clear': { computer: 'h1', scope: 'archived' },
  'tool.add': { computer: 'h1', server: 'Linear' },
  'computer.tool': { computer: 'h1', server: 's', tool: 't' },
  'computer.add': {},
  'computer.remove': { computer: 'h1' },
  'setting.change': { changes: [{ path: 'defaultModel', value: 'opus' }] },
  'memory.change': { memory: 'm', change: 'Delete it' },
  'bug.report': { title: 't' },
  'access.change': { setting: 'Control Patch', to: 'Allow' },
  'ai-account.change': { change: 'Sign it out' },
  'key.change': { key: 'openai', change: 'Replace the key' },
  'command.add': { runs: 'Before every message', command: 'node x.js' },
  'app.connect': { app: 'a', speaks: true, starts: false },
  'device.add': {},
  'device.remove': { device: 'd' },
  'server.move': { to: 'Home server' },
};

const names = {
  chat: (id: string) => id,
  computer: (id: string) => id,
  account: (id: string) => id,
};

describe('the list of requests', () => {
  test('every request has a valid example, and a card that says its title', () => {
    expect(Object.keys(SUBJECTS).sort()).toEqual([...REQUEST_IDS].sort());
    for (const id of REQUEST_IDS) {
      const use = { request: id, subject: SUBJECTS[id] } as Use;
      const card = cardOf([use], names);
      expect(card.title, id).toBe(REQUESTS[id].title);
      expect(card.group, id).toBe(REQUESTS[id].group);
    }
  });

  test("the card of an agent's own tool holds no details, so nothing it was given can be too long for it", () => {
    for (const id of [
      'command.run',
      'edit.file',
      'web.open',
      'tool.use',
      'plan.start',
      'folder.trust',
    ] as const) {
      const card = cardOf([{ request: id, subject: SUBJECTS[id] } as Use], names);
      expect(card.details, id).toEqual([]);
      expect(card.group).toBe('files');
    }
  });

  test('a subject with a field the request does not know is refused', () => {
    for (const id of REQUEST_IDS) {
      const bad = { request: id, subject: { ...(SUBJECTS[id] as object), extra: 1 } } as Use;
      expect(() => cardOf([bad], names), id).toThrow();
    }
  });

  test("the words are the design file's, and only one title is used twice", () => {
    const file = fileURLToPath(
      new URL('../../../../design/permissions-v2/permission_requests.py', import.meta.url),
    );
    const designed = [...readFileSync(file, 'utf8').matchAll(/^ {2}\('([^']+)', \[/gm)].map(
      (m) => m[1],
    );
    expect(designed).toHaveLength(54);
    const ours = REQUEST_IDS.map((id) => REQUESTS[id].title);
    // `computer.tool` is the server's own call to an MCP tool; `tool.use` is the host's.
    expect(ours.filter((t, i) => ours.indexOf(t) !== i)).toEqual(['Use a connected tool']);
    expect([...new Set(ours)].sort()).toEqual([...new Set(designed)].sort());
  });

  test('a request is asked every time only where the design says so', () => {
    const every = REQUEST_IDS.filter((id) => REQUESTS[id].every(SUBJECTS[id] as never));
    expect(every).toEqual(['access.change']);
    expect(REQUESTS['screen.use'].every({ computer: 'h', patch: true } as never)).toBe(true);
  });

  test('requests of the accounts group cannot be allowed beyond once', () => {
    for (const id of REQUEST_IDS) {
      if (REQUESTS[id].group === 'accounts') {
        expect(REQUESTS[id].reach(SUBJECTS[id] as never), id).toBe('none');
      }
    }
  });
});
