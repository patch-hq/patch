// patch_experimental_list — the host side of the agent's read of Settings → Experimental features.
// The switches live in the account's shared settings, so the route goes to the server over the
// link. NO FALLBACK: a downed link or a server refusal is a loud error.

import { describe, it, expect } from 'vitest';
import { EXPERIMENTAL_FEATURES } from '@patch/wire';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import type { ServerApiCall, ServerApiAnswer } from '../src/accountsClient.js';

const LOCAL_KEY = 'local-secret';
const AUTH = { authorization: `Bearer ${LOCAL_KEY}` };

async function setup(answer: (c: ServerApiCall) => ServerApiAnswer | Promise<ServerApiAnswer>) {
  const calls: ServerApiCall[] = [];
  const app = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      serverApi: async (c) => {
        calls.push(c);
        return answer(c);
      },
    }),
  );
  return { app, calls };
}

const settings = (on: string[]) => ({
  status: 200,
  body: { settings: Object.fromEntries(on.map((k) => [k, true])) },
});

describe('/internal/experimental', () => {
  it('lists every feature, each off unless the settings say on', async () => {
    const { app, calls } = await setup(() => settings(['experimentalViews']));
    const res = await app.inject({ method: 'GET', url: '/internal/experimental', headers: AUTH });
    expect(res.statusCode).toBe(200);
    const { features } = res.json() as { features: { key: string; enabled: boolean }[] };
    expect(features.map((f) => f.key)).toEqual(EXPERIMENTAL_FEATURES.map((f) => f.key));
    expect(features.filter((f) => f.enabled).map((f) => f.key)).toEqual(['experimentalViews']);
    expect(calls).toEqual([{ method: 'GET', path: '/api/settings/shared' }]);
  });

  it('a refusal the server worded reaches the tool in its words', async () => {
    const refusal = { error: 'nope', message: 'not for you' };
    const { app } = await setup(() => ({ status: 403, body: refusal }));
    const res = await app.inject({ method: 'GET', url: '/internal/experimental', headers: AUTH });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(refusal);
  });

  it('a refusal the server did not word names the call and its status', async () => {
    const { app } = await setup(() => ({ status: 500, body: '' }));
    const res = await app.inject({ method: 'GET', url: '/internal/experimental', headers: AUTH });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: 'server_refused',
      message: 'GET /api/settings/shared: server answered 500',
    });
  });
});
