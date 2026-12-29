// A control route that can ask a person about "a part of Patch made for a person" has words for its card's
// title, so the card never falls back to a generic one (spec/10 § Callers).

import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { HOST_ROUTE_WORDS, interfaceTitle } from '@patch/wire';
import { buildControl } from '../src/control/app.js';
import { controlStances } from '../src/control/kit.js';
import { testControlDeps } from './helpers/controlDeps.js';

let app: FastifyInstance | undefined;
afterEach(async () => app?.close());

/** Switched-on routes that always name an action of their own (the screen's, a webhook watch's), so never reach this card. */
const OWN_USE = new Set([
  ...['act', 'keys', 'look', 'mouse', 'open', 'screenshot', 'type'].map(
    (op) => `POST /internal/screen/${op}`,
  ),
  'POST /internal/webhook-watch',
]);

/** A tool switched on is held to its switch, and a restricted turn is asked about it with no action of its own. */
const asked = async (): Promise<string[]> => {
  app = await buildControl(testControlDeps());
  return [...controlStances(app)]
    .filter(
      ([key, stance]) => stance === 'switched-on' && !key.startsWith('HEAD ') && !OWN_USE.has(key),
    )
    .map(([key]) => key)
    .sort();
};

describe('the words for a control route', () => {
  it('cover every route a restricted turn may be asked about, and no other', async () => {
    const routes = await asked();
    expect(routes.filter((key) => !(key in HOST_ROUTE_WORDS))).toEqual([]);
    expect(Object.keys(HOST_ROUTE_WORDS).filter((key) => !routes.includes(key))).toEqual([]);
  });

  it('are found from the path a request really has', () => {
    for (const [key, words] of Object.entries(HOST_ROUTE_WORDS)) {
      const [method, path] = key.split(' ') as [string, string];
      expect(interfaceTitle(method, path), key).toBe(words);
      expect(interfaceTitle(method, `${path}?a=1`), key).toBe(words);
    }
  });

  it('are plain words in the house style', () => {
    for (const [key, words] of Object.entries(HOST_ROUTE_WORDS)) {
      expect(words, key).toMatch(/^[A-Z][a-z]+ /);
      expect(words.length, key).toBeLessThanOrEqual(45);
      expect(words, key).not.toMatch(/[/:_]|\b(hosts?|daemons?|routes?|ids?)\b/i);
    }
  });
});
