// A host reads the shared accounts over the link it already holds
// (`patch.accounts.request`), a chat's agent changes them once a person allows it,
// and the answer goes back to the asking host.

import { accessBody } from './helpers/access-body.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { needsPerson, AGENT_ACCESS_PROTOCOL, type WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type Res = Extract<WireEvent, { type: 'patch.accounts.response' }>;
let n = 0;

describe('accounts rpc bridge', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-accounts-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function makeApp() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(9));
    const data = mkdtempSync(join(dir, 'data-'));
    const registry = Registry.load(data);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-web', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'web',
    });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({
      logger: false,
      registry,
      dataDir: data,
      hostLink,
      validateClaudeToken: async (t: string) => ({ kind: 'valid', organizationId: `org-${t}` }),
      jobsWatch: false,
      gcalSubscriptions: false,
    });
    const addAccount = async (token: string, label: string): Promise<string> => {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/accounts/claude-code',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { token, label },
      });
      expect(res.statusCode, res.body).toBe(200);
      const claude = (res.json() as { secrets: { claude: Array<{ id: string; label: string }> } })
        .secrets.claude;
      return claude.find((c) => c.label === label)!.id;
    };
    const ask = async (req: Record<string, unknown>): Promise<Res> => {
      const requestId = `r${++n}`;
      await hostLink.emit(
        { type: 'patch.accounts.request', requestId, ...req } as WireEvent,
        'host-1',
      );
      for (let i = 0; i < 300; i++) {
        const hit = hostLink.sent.find(
          (s) => s.event.type === 'patch.accounts.response' && s.event.requestId === requestId,
        );
        if (hit) {
          expect(hit.hostId).toBe('host-1'); // back to the host that asked
          return hit.event as Res;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('no patch.accounts.response');
    };
    const setMode = async (mode: 'ask' | 'always') => {
      const res = await built.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: { authorization: `Bearer ${jwt}` },
        payload: {
          agentAccess: {
            ...accessBody('ask').agentAccess,
            accounts: mode === 'always' ? 'allow' : 'ask',
          },
        },
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    return { built, ask, addAccount, hostLink, setMode };
  }

  it('lists the accounts for a host, and refuses it a change of order or strategy', async () => {
    const { built, ask, addAccount, hostLink } = await makeApp();
    try {
      const a = await addAccount('tok-a', 'Work');
      const b = await addAccount('tok-b', 'Personal');

      const listed = await ask({ op: 'list' });
      expect(listed.ok).toBe(true);
      expect(
        (listed.result as { claude: Array<{ label: string }> }).claude.map((x) => x.label),
      ).toEqual(['Work', 'Personal']);

      await hostLink.emit(
        {
          type: 'host.account',
          hostId: 'host-1',
          backendId: 'claude-code',
          connected: true,
          accounts: [
            {
              id: a,
              label: 'Work',
              connected: true,
              usage: { week: { status: 'allowed', utilization: 0.4 }, at: 5 },
            },
          ],
        } as WireEvent,
        'host-1',
      );
      const withUsage = await ask({ op: 'list' });
      const rows = (withUsage.result as { claude: Array<{ id: string; usage?: unknown }> }).claude;
      expect(rows.find((x) => x.id === a)?.usage).toEqual({
        week: { status: 'allowed', utilization: 0.4 },
        at: 5,
      });
      expect(rows.find((x) => x.id === b)?.usage).toBeUndefined();

      for (const change of [
        { op: 'order', backendId: 'claude-code', accountIds: [b, a] },
        { op: 'strategy', backendId: 'claude-code', strategy: 'round-robin' },
      ]) {
        const refused = await ask(change);
        expect(refused.ok).toBe(false);
        expect(refused.error).toEqual({
          code: 'needs_person',
          message: needsPerson(`change the account ${change.op}`).message,
        });
      }
      const after = (await ask({ op: 'list' })).result as {
        strategy: { claude: string };
        claude: Array<{ label: string }>;
      };
      expect(after.claude.map((x) => x.label)).toEqual(['Work', 'Personal']);
      expect(after.strategy).toEqual((listed.result as typeof after).strategy);
    } finally {
      await built.app.close();
    }
  });

  it("asks a person before a chat's agent changes the order, by the accounts' names", async () => {
    const { built, ask, addAccount, hostLink, setMode } = await makeApp();
    try {
      hostLink.protocol = AGENT_ACCESS_PROTOCOL;
      hostLink.addOnlineHost('host-1');
      await hostLink.emit(
        { type: 'chat.spawned', hostId: 'host-1', chatId: 'c1', folder: '/work' } as WireEvent,
        'host-1',
      );
      const a = await addAccount('tok-a', 'Work');
      const b = await addAccount('tok-b', 'Personal');
      const order = {
        op: 'order',
        backendId: 'claude-code',
        accountIds: [b, a],
        chatId: 'c1',
      };
      const labels = async () =>
        ((await ask({ op: 'list' })).result as { claude: { label: string }[] }).claude.map(
          (x) => x.label,
        );

      await setMode('ask');
      const asked = await ask(order);
      expect(asked).toMatchObject({ ok: false, access: { error: 'approval_required' } });
      expect(JSON.stringify(asked.access)).toMatch(/Personal .*Work /);
      expect(await labels()).toEqual(['Work', 'Personal']);
      // A chat that is not on the host that names it is nobody's.
      expect(await ask({ ...order, chatId: 'elsewhere' })).toMatchObject({
        access: { error: 'never_for_agents' },
      });

      await setMode('always');
      const done = await ask(order);
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
      expect(await labels()).toEqual(['Personal', 'Work']);
    } finally {
      await built.app.close();
    }
  });
});
