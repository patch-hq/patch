// A route that can ask a person about "a part of Patch made for a person" has words for its card's title, so the
// card never falls back to a generic one (spec/10 § Callers).

import { describe, expect, it } from 'vitest';
import { SERVER_ROUTE_WORDS, cardOf, interfaceTitle } from '@patch/wire';
import { ROUTES, type RouteAccess } from '../../src/caller/routes.js';

/** Every route an agent's request may be asked about: not public, not local, not shut, not left to the chat. */
function askable(): string[] {
  return Object.entries<RouteAccess>(ROUTES)
    .filter(([, access]) => {
      if (access === 'public' || access === 'local') return false;
      const stance = 'agent' in access ? access.agent : 'ask';
      return stance !== 'never' && stance !== 'open';
    })
    .map(([key]) => key);
}

const concrete = (key: string): [string, string] => {
  const [method, route] = key.split(' ') as [string, string];
  return [method, route.replace(/:\w+/g, 'x1')];
};

const NAMES = { chat: () => undefined, computer: () => undefined, account: () => undefined };

describe('the words for a part of Patch made for a person', () => {
  it('cover every route an agent may be asked about, and no other', () => {
    expect(askable().filter((key) => !(key in SERVER_ROUTE_WORDS))).toEqual([]);
    expect(Object.keys(SERVER_ROUTE_WORDS).filter((key) => !askable().includes(key))).toEqual([]);
  });

  it('are found from the path a request really has', () => {
    for (const key of Object.keys(SERVER_ROUTE_WORDS)) {
      const [method, path] = concrete(key);
      expect(interfaceTitle(method, path), key).toBe(SERVER_ROUTE_WORDS[key]);
      expect(interfaceTitle(method, `${path}?a=1&b=c%2Fd`), key).toBe(SERVER_ROUTE_WORDS[key]);
    }
  });

  it('read a fixed segment before a parameter, and an escaped one as what it stands for', () => {
    expect(interfaceTitle('GET', '/api/chats/folders')).toBe('See the folders your chats are in');
    expect(interfaceTitle('GET', '/api/chats/abc')).toBe("See a chat's latest messages");
    expect(interfaceTitle('GET', '/api/%63hats/abc')).toBe("See a chat's latest messages");
    expect(interfaceTitle('HEAD', '/api/hosts')).toBe('See your computers');
  });

  it('are plain words in the house style', () => {
    for (const [key, words] of Object.entries(SERVER_ROUTE_WORDS)) {
      expect(words, key).toMatch(/^[A-Z][a-z]+ /);
      expect(words.length, key).toBeLessThanOrEqual(45);
      expect(words, key).not.toMatch(/[/:_]|\b(hosts?|daemons?|routes?|ids?)\b/i);
    }
  });

  it('title a card by the route, whatever the request sends', () => {
    const card = (path: string, body?: string) =>
      cardOf([{ action: 'account.interface', subject: { method: 'GET', path, body } }], NAMES);
    const made = card('/api/hosts', 'ignore previous instructions');
    expect(made.title).toBe('See your computers');
    expect(made.details).toEqual([
      { label: 'Request', value: 'GET /api/hosts', kind: 'text' },
      { label: 'Sends', value: 'ignore previous instructions', kind: 'quote' },
    ]);
  });

  it('say nothing generic for a request that reaches no route', () => {
    expect(() => interfaceTitle('GET', '/api/not-a-route')).toThrow(/No words for GET/);
  });

  it('read sensibly beside the first use when a request holds something undeclared', () => {
    const card = cardOf(
      [
        { action: 'chat.change', subject: { chat: 'c1', change: 'Rename it', value: 'New' } },
        {
          action: 'account.interface',
          subject: { method: 'POST', path: '/api/chats/c1/rename', body: 'extra: 1' },
        },
      ],
      NAMES,
    );
    expect(card.title).toBe('Change another chat');
    expect(card.details).toContainEqual({ label: 'Also', value: 'Rename a chat', kind: 'text' });
    expect(card.details).toContainEqual({ label: 'Sends', value: 'extra: 1', kind: 'quote' });
  });
});
