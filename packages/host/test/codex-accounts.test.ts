import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAccounts, codexUsage } from '../src/codexAccounts.js';
import { AccountLedger } from '../src/accounts/ledger.js';
describe('Codex accounts as the chooser sees them', () => {
  async function held() {
    const accounts = new CodexAccounts({
      ledger: new AccountLedger(),
      root: join(mkdtempSync(join(tmpdir(), 'patch-codex-held-')), 'openai'),
      hostId: 'd',
      executable: '/bin/false',
      onChange: () => {},
    });
    await accounts.applyShared([
      { id: 'a', label: 'A', kind: 'chatgpt', connected: true, identity: 'pool' },
      { id: 'b', label: 'B', kind: 'chatgpt', connected: true, identity: 'pool', auto: false },
      { id: 'paid', label: 'Paid', kind: 'apiKey', connected: true },
    ]);
    return accounts;
  }

  it('lists a provider kind per scope, with the pool, the auto flag and what bills dollars', async () => {
    const accounts = await held();
    expect(accounts.held('codex:chatgpt').map((a) => [a.id, a.pool, a.auto])).toEqual([
      ['a', 'pool', undefined],
      ['b', 'pool', false],
    ]);
    expect(accounts.held('codex:apiKey')).toMatchObject([{ id: 'paid', billsDollars: true }]);
    expect(accounts.held('codex')).toHaveLength(3);
    await accounts.close();
  });

  it('hands a turn only an account that is held, connected and of the model’s kind', async () => {
    const accounts = await held();
    expect(() => accounts.chosen('paid', 'chatgpt')).toThrow(/no longer available/);
    expect(() => accounts.chosen('missing', 'chatgpt')).toThrow(/no longer available/);
    await accounts.close();
  });

  it('converts percentage and seconds and retains absent windows', () => {
    expect(
      codexUsage(
        { rateLimits: { primary: { usedPercent: 25, resetsAt: 100, windowDurationMins: 300 } } },
        123,
      ),
    ).toEqual({ session: { status: 'allowed', utilization: 0.25, resetsAt: 100000 }, at: 123 });
    expect(codexUsage({}, 123)).toBeUndefined();
  });
  it('labels a window by its length, so a weekly-only plan is not shown as 5-hour', () => {
    expect(
      codexUsage(
        { rateLimits: { primary: { usedPercent: 4, resetsAt: 100, windowDurationMins: 10080 } } },
        123,
      ),
    ).toEqual({ week: { status: 'allowed', utilization: 0.04, resetsAt: 100000 }, at: 123 });
  });
  it('reports both windows when a plan has a 5-hour and a weekly limit together', () => {
    expect(
      codexUsage(
        {
          rateLimits: {
            primary: { usedPercent: 25, resetsAt: 100, windowDurationMins: 300 },
            secondary: { usedPercent: 16, resetsAt: 200, windowDurationMins: 10080 },
          },
        },
        123,
      ),
    ).toEqual({
      session: { status: 'allowed', utilization: 0.25, resetsAt: 100000 },
      week: { status: 'allowed', utilization: 0.16, resetsAt: 200000 },
      at: 123,
    });
  });
  it('drops a near-empty reset that moved since the last reading, keeps one that held still', () => {
    const result = (resetsAt: number) => ({
      rateLimits: { primary: { usedPercent: 1, resetsAt, windowDurationMins: 10080 } },
    });
    const prev = { week: { usedPercent: 1, resetsAt: 100_000 } };
    expect(codexUsage(result(200), 123, prev)?.week).toEqual({
      status: 'allowed',
      utilization: 0.01,
    });
    expect(codexUsage(result(100), 123, prev)?.week).toEqual({
      status: 'allowed',
      utilization: 0.01,
      resetsAt: 100_000,
    });
  });
  it('drops resetsAt at 0% used — OpenAI reports it as now + full window, which is not a real reset instant', () => {
    expect(
      codexUsage(
        { rateLimits: { primary: { usedPercent: 0, resetsAt: 100, windowDurationMins: 10080 } } },
        123,
      ),
    ).toEqual({ week: { status: 'allowed', utilization: 0 }, at: 123 });
  });
});

describe('CodexAccounts — the list is the server’s (spec/01 § Settings)', () => {
  function boot(): { accounts: CodexAccounts; root: string; changes: () => number } {
    const root = join(mkdtempSync(join(tmpdir(), 'patch-codex-shared-')), 'openai');
    let changes = 0;
    // A Codex that cannot start: nothing here may reach the network.
    const accounts = new CodexAccounts({
      ledger: new AccountLedger(),
      root,
      hostId: 'd1',
      executable: '/bin/false',
      onChange: () => void changes++,
    });
    return { accounts, root, changes: () => changes };
  }
  const shared = (id: string, connected = true) => ({
    id,
    label: id.toUpperCase(),
    kind: 'chatgpt' as const,
    connected,
  });

  it('takes the snapshot’s accounts in its order and writes no login', async () => {
    const { accounts, root } = boot();
    await accounts.applyShared([shared('b'), { ...shared('a'), kind: 'apiKey' }]);
    expect(accounts.report().accounts?.map((a) => a.id)).toEqual(['b', 'a']);
    expect(existsSync(join(root, 'b', 'auth.json'))).toBe(false);
    expect(existsSync(join(root, 'a', 'auth.json'))).toBe(false);
    await accounts.close();
  });

  it('removes a login an earlier host version stored, from the file and the keyring', async () => {
    const root = join(mkdtempSync(join(tmpdir(), 'patch-codex-stored-')), 'openai');
    const home = join(root, 'a');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'auth.json'), '{"tokens":{"access_token":"stored"}}');
    writeFileSync(
      join(root, 'accounts.json'),
      JSON.stringify([{ id: 'a', label: 'A', kind: 'chatgpt', home, store: 'keyring' }]),
    );
    const removed: string[] = [];
    const accounts = new CodexAccounts({
      ledger: new AccountLedger(),
      root,
      hostId: 'd1',
      executable: '/bin/false',
      onChange: () => {},
      deleteKeyring: async (user) => void removed.push(user),
    });
    await accounts.applyShared([shared('a')]);
    expect(existsSync(join(home, 'auth.json'))).toBe(false);
    expect(removed).toHaveLength(1);
    await accounts.close();
  });

  it('drops an account the server no longer holds, and lists a disconnected one', async () => {
    const { accounts } = boot();
    await accounts.applyShared([shared('a'), shared('b')]);
    await accounts.applyShared([shared('a', false)]);
    const report = accounts.report().accounts ?? [];
    expect(report.map((a) => a.id)).toEqual(['a']);
    expect(report[0]?.connected).toBe(false);
    await accounts.close();
  });

  it('reports a turn that met the limit as a refusal for the server to derive from', async () => {
    const { accounts } = boot();
    await accounts.applyShared([shared('a')]);
    expect(accounts.report().accounts?.[0]?.refusal).toBeUndefined();
    accounts.refused('a', 'ChatGPT usage limit reached', undefined);
    const refusal = accounts.report().accounts?.[0]?.refusal;
    expect(refusal).toMatchObject({ kind: 'limit', message: 'ChatGPT usage limit reached' });
    expect(refusal?.at).toBeGreaterThan(0);
    await accounts.close();
  });
});
