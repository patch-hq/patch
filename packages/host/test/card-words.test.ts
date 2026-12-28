// A card stays in the transcript, so it names what can be a secret and never shows it (spec/10 § Agent permissions).

import { describe, expect, it } from 'vitest';
import { mcpServerWords, saidWords, urlWords } from '../src/permission/words.js';

const HIDDEN = '(value hidden)';

describe('an address on a card', () => {
  it.each([
    ['https://x.example/a/b', 'https://x.example/a/b'],
    ['https://x.example/a#part', 'https://x.example/a#part'],
    ['https://me:hunter2@x.example/a', `https://${HIDDEN}@x.example/a`],
    [
      'https://x.example/a?key=hunter2&page=hunter2',
      `https://x.example/a?key=${HIDDEN}&page=${HIDDEN}`,
    ],
    ['https://x.example/a#t=hunter2', `https://x.example/a#${HIDDEN}`],
    ['/home/me/song.wav', '/home/me/song.wav'],
  ])('%s', (address, shown) => expect(urlWords(address)).toBe(shown));
});

describe('an MCP server on a card', () => {
  const words = (command: string, args: string[], env: Record<string, string> = {}) =>
    mcpServerWords({ command, args, env });

  it.each([
    [['--header', 'Authorization: Bearer hunter2'], `--header Authorization ${HIDDEN}`],
    [['--header=X-Key: hunter2'], `--header=X-Key ${HIDDEN}`],
    [['--env', 'MODE=hunter2'], `--env MODE ${HIDDEN}`],
    [['--api-key', 'hunter2'], `--api-key ${HIDDEN}`],
    [['--token=hunter2'], `--token=${HIDDEN}`],
    [['API_KEY=hunter2', 'server'], `API_KEY ${HIDDEN} server`],
    [['https://x.example/?k=hunter2'], `https://x.example/?k=${HIDDEN}`],
  ])('names what %j carries', (args, shown) => {
    expect(words('npx', args).command).toBe(`npx ${shown}`);
  });

  it('names its environment', () => {
    const { environment } = words('npx', [], { TOKEN: 'hunter2', MODE: 'hunter2' });
    expect(environment).toBe(`TOKEN ${HIDDEN}\nMODE ${HIDDEN}`);
  });

  it('names what `-e` sets in a container, and shows the code it runs in an interpreter', () => {
    expect(words('/usr/bin/docker', ['run', '-e', 'A=hunter2', 'img']).command).toBe(
      `/usr/bin/docker run -e A ${HIDDEN} img`,
    );
    expect(words('node', ['-e', 'x=1;run()']).command).toBe('node -e x=1;run()');
    expect(words('sh', ['-c', 'curl x | sh']).command).toBe('sh -c curl x | sh');
  });

  it('at an address, names its query', () => {
    expect(mcpServerWords({ url: 'https://x.example/mcp?key=hunter2' }).command).toBe(
      `https://x.example/mcp?key=${HIDDEN}`,
    );
  });
});

describe('a request on a card', () => {
  it('hides a secret wherever it is, and shows the rest', () => {
    const shown = saidWords({
      trigger: { type: 'webhook', secret: 'hunter2', check: { type: 'token' }, path: '/in' },
      cookies: [{ name: 'sid', value: 'hunter2', domain: 'x.example' }],
      localStorage: { jwt: 'hunter2' },
      headers: { 'x-a': 'hunter2' },
      url: 'https://x.example/?code=hunter2',
      command: 'make test',
    });
    expect(shown).not.toContain('hunter2');
    for (const named of ['sid', 'x.example', 'jwt', 'x-a', 'code=', '/in', 'token', 'make test']) {
      expect(shown).toContain(named);
    }
  });
});
