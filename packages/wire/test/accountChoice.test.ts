import { describe, expect, it } from 'vitest';
import { accountChoice } from '../src/accountChoice.js';
import type { AccountUsageRow } from '../src/limit-controls.js';

const NOW = 1_000_000;
const bedrock = (hostId: string) => ({
  hostId,
  awsProfile: 'p',
  awsRegion: 'eu-west-2',
  regionPrefix: 'eu' as const,
  monthlyCapUsd: 100,
  spentUsd: 0,
  spentMonth: '2026-11',
});
const secrets = {
  claude: [
    { id: 'a', label: 'work', connected: true },
    { id: 'b', label: 'Default', connected: true },
    { id: 'x', label: 'off', connected: false },
    { id: 'aws', label: 'Bedrock', connected: true, auto: false, bedrock: bedrock('h1') },
  ],
  codex: [],
};
const limited: AccountUsageRow = {
  key: 'claude-code:a',
  providerId: 'claude',
  accountId: 'a',
  label: 'work',
  backend: 'Claude',
  title: 'work',
  usage: { session: { status: 'rejected', resetsAt: NOW + 60_000 } },
};
const choose = (over: Partial<Parameters<typeof accountChoice>[0]> = {}) =>
  accountChoice({
    pinnedId: null,
    ranOnId: null,
    model: 'claude-sonnet-5',
    hostId: 'h1',
    secrets,
    rows: [],
    now: NOW,
    formatAt: (at) => `at ${at}`,
    ...over,
  });

describe('accountChoice', () => {
  it('lists Automatic first, then the connected accounts this host can run', () => {
    expect(choose().options.map((o) => o.label)).toEqual([
      'Automatic',
      'work',
      'Default',
      'Bedrock',
    ]);
    expect(choose({ hostId: 'h2' }).options.map((o) => o.label)).toEqual([
      'Automatic',
      'work',
      'Default',
    ]);
  });

  it('reads Automatic, with the account a turn ran on, or the pinned account', () => {
    expect(choose().label).toBe('Automatic');
    expect(choose({ ranOnId: 'b' }).label).toBe('Automatic · on Default');
    expect(choose({ ranOnId: 'b' }).automaticOn).toBe('Default');
    expect(choose({ pinnedId: 'a', ranOnId: 'b' })).toMatchObject({ pinned: 'a', label: 'work' });
  });

  it('ignores a pin this model and host cannot run on', () => {
    expect(choose({ pinnedId: 'aws', hostId: 'h2' }).pinned).toBeNull();
    expect(choose({ pinnedId: 'gone' }).label).toBe('Automatic');
  });

  it('says when a limited account is back', () => {
    const opts = choose({ rows: [limited] }).options;
    expect(opts.find((o) => o.id === 'a')?.detail).toBe(`back at ${NOW + 60_000}`);
    expect(opts.find((o) => o.id === 'b')?.detail).toBeUndefined();
  });

  it('is not choosable with fewer than two accounts', () => {
    expect(choose({ secrets: { claude: [secrets.claude[0]!], codex: [] } }).choosable).toBe(false);
    expect(choose().choosable).toBe(true);
  });

  it('lists an ACP agent’s own accounts only', () => {
    const acp = [
      { id: 'g1', agentId: 'gemini', label: 'g1', last4: '1' },
      { id: 'g2', agentId: 'gemini', label: 'g2', last4: '2' },
      { id: 'o1', agentId: 'other', label: 'o1', last4: '3' },
    ];
    expect(
      choose({ model: 'acp/gemini/auto', secrets: { ...secrets, acp } }).options.map((o) => o.id),
    ).toEqual([null, 'g1', 'g2']);
  });
});
