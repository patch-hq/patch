import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signInByApproval } from '../src/signin.js';

function deps(states: string[], calls: string[]) {
  return {
    label: 'cli',
    onRequested: () => {},
    readCode: async () => ' 123456 ',
    sleep: async () => {},
    now: () => 0,
    rest: {
      post: async (path: string, body?: unknown) => {
        calls.push(`POST ${path} ${JSON.stringify(body)}`);
        if (path.endsWith('/request')) return { id: 'i1', secret: 's1', expiresAt: 1000 };
        return { credential: 'jwt', surfaceId: 'sf' };
      },
      get: async (path: string, headers: Record<string, string>) => {
        calls.push(`GET ${path} ${JSON.stringify(headers)}`);
        return { state: states.shift() };
      },
    },
  } as never;
}

test('signInByApproval: waits for approval, then redeems the typed code with no bearer', async () => {
  const calls: string[] = [];
  const out = await signInByApproval(deps(['pending', 'approved'], calls));
  assert.equal(out.credential, 'jwt');
  assert.equal(
    calls[0],
    'POST /api/auth/signin/request {"clientType":"surface-cli","label":"cli"}',
  );
  // The secret rides in a header, never in the address a proxy logs.
  assert.deepEqual(
    calls.filter((c) => c.startsWith('GET')),
    Array(2).fill('GET /api/auth/signin/i1/state {"x-signin-secret":"s1"}'),
  );
  assert.match(calls.at(-1)!, /redeem \{"secret":"s1","code":"123456"\}/);
});

test('signInByApproval: a denied request fails loudly', async () => {
  await assert.rejects(signInByApproval(deps(['denied'], [])), /denied/);
});
