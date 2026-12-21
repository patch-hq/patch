// Claude on Amazon Bedrock accounts on a host (spec/10 § Backend credentials,
// § Choosing an account, § Spending caps). A FAKE AWS throughout: profiles are
// read from temp files named by AWS_CONFIG_FILE / AWS_SHARED_CREDENTIALS_FILE,
// and the AWS CLI is a stubbed child process. Nothing reaches AWS or Anthropic,
// and the real ~/.aws is never read.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeStoredAccount } from '@patch/auth';
import {
  BEDROCK_CAP_REACHED,
  BedrockSignIn,
  bedrockRunOf,
  checkAwsProfile,
  claudeAccountsIdentity,
  readAwsProfiles,
  type ExecFileFn,
} from '../src/bedrockAccounts.js';
import pino from 'pino';
import { BACKGROUND_ACCOUNT_AUTO, bedrockAtCap, bedrockCapResetsAt } from '@patch/wire';
import {
  AccountChooser,
  AccountDirectory,
  type HeldAccount,
} from '../src/accounts/accountChoice.js';
import { createAccountState } from '../src/accounts/accountState.js';
import type { ClaudeAccounts } from '../src/accounts/claudeAccounts.js';
import { claudeHeldAccounts } from '../src/accounts/claudeHeld.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import { createOneShots } from '../src/accounts/oneShots.js';

let dir: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-aws-'));
  env = {
    AWS_CONFIG_FILE: join(dir, 'config'),
    AWS_SHARED_CREDENTIALS_FILE: join(dir, 'credentials'),
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('readAwsProfiles', () => {
  it('names default, [profile x] and credentials sections with their region, nothing else', () => {
    writeFileSync(
      env.AWS_CONFIG_FILE!,
      [
        '# a comment',
        '[default]',
        'region = us-east-1',
        '',
        '[profile work]',
        'sso_session = corp',
        'region=eu-west-2',
        's3 =',
        '  region = ignored-nested',
        '',
        '[sso-session corp]',
        'sso_region = eu-west-1',
        '',
        '[profile  spaced]',
        'output = json',
      ].join('\n'),
    );
    writeFileSync(
      env.AWS_SHARED_CREDENTIALS_FILE!,
      [
        '[default]',
        'aws_access_key_id = AKIAFAKE',
        'aws_secret_access_key = fake',
        'region = ap-south-1',
        '[keys-only]',
        'aws_access_key_id = AKIAFAKE2',
        'region = ap-southeast-2',
      ].join('\n'),
    );
    const profiles = readAwsProfiles(env, dir);
    expect(profiles).toEqual([
      { name: 'default', region: 'us-east-1' },
      { name: 'work', region: 'eu-west-2' },
      { name: 'spaced' },
      { name: 'keys-only', region: 'ap-southeast-2' },
    ]);
    // Names and regions only: no key from either file is reported.
    expect(JSON.stringify(profiles)).not.toMatch(/AKIA|fake|corp/);
  });

  it('reads none when the files are missing, and uses ~/.aws without the overrides', () => {
    expect(readAwsProfiles(env, dir)).toEqual([]);
    // No override: the home passed in is the one read.
    expect(readAwsProfiles({}, dir)).toEqual([]);
  });
});

describe('checkAwsProfile (a stubbed AWS CLI)', () => {
  const profiles = () => [{ name: 'work', region: 'eu-west-2' }];
  const now = () => Date.UTC(2026, 10, 23, 12);

  it('a current profile is signed in; the CLI is asked for that profile with no host credentials', async () => {
    const calls: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const exec: ExecFileFn = async (_file, args, options) => {
      calls.push({ args, env: options.env });
      return {
        stdout: JSON.stringify({
          Version: 1,
          AccessKeyId: 'AKIAFAKE',
          SecretAccessKey: 'fake-secret',
          SessionToken: 'fake-session',
          Expiration: '2026-11-23T13:00:00Z',
        }),
        stderr: '',
      };
    };
    const result = await checkAwsProfile('work', {
      profiles,
      exec,
      now,
      env: { AWS_ACCESS_KEY_ID: 'AKIAHOST', AWS_PROFILE: 'other', PATH: '/bin' },
    });
    expect(result).toEqual({ exists: true, signedIn: true });
    expect(JSON.stringify(result)).not.toMatch(/AKIA|fake/);
    expect(calls[0]!.args).toEqual([
      'configure',
      'export-credentials',
      '--profile',
      'work',
      '--format',
      'process',
    ]);
    expect(calls[0]!.env['AWS_ACCESS_KEY_ID']).toBeUndefined();
    expect(calls[0]!.env['AWS_PROFILE']).toBeUndefined();
    expect(calls[0]!.env['PATH']).toBe('/bin');
  });

  it('credentials past their expiry are signed out', async () => {
    const exec: ExecFileFn = async () => ({
      stdout: JSON.stringify({ Version: 1, Expiration: '2026-11-23T11:00:00Z' }),
      stderr: '',
    });
    expect(await checkAwsProfile('work', { profiles, exec, now })).toEqual({
      exists: true,
      signedIn: false,
      error: 'AWS sign-in expired',
    });
  });

  it('an expired SSO login (the CLI refuses) is signed out, in the CLI’s words', async () => {
    const exec: ExecFileFn = async () => {
      throw Object.assign(new Error('Command failed'), {
        code: 255,
        stderr: '\nError when retrieving token from sso: Token has expired and refresh failed\n',
      });
    };
    expect(await checkAwsProfile('work', { profiles, exec, now })).toEqual({
      exists: true,
      signedIn: false,
      error: 'Error when retrieving token from sso: Token has expired and refresh failed',
    });
  });

  it('no AWS CLI cannot check: signedIn null', async () => {
    const exec: ExecFileFn = async () => {
      throw Object.assign(new Error('spawn aws ENOENT'), { code: 'ENOENT' });
    };
    const result = await checkAwsProfile('work', { profiles, exec, now });
    expect(result.exists).toBe(true);
    expect(result.signedIn).toBeNull();
    expect(result.error).toMatch(/AWS CLI/);
  });

  it('a profile the host does not have is not asked about', async () => {
    let asked = false;
    const exec: ExecFileFn = async () => {
      asked = true;
      return { stdout: '{}', stderr: '' };
    };
    const result = await checkAwsProfile('missing', { profiles, exec, now });
    expect(result).toMatchObject({ exists: false, signedIn: null });
    expect(result.error).toMatch(/"missing"/);
    expect(asked).toBe(false);
  });
});

const bedrockFields = {
  hostId: 'host-a',
  awsProfile: 'work',
  awsRegion: 'eu-west-2',
  regionPrefix: 'eu' as const,
  monthlyCapUsd: 100,
  spentUsd: 10,
  spentMonth: '2026-11',
};

describe('BedrockSignIn', () => {
  it('checks held Bedrock accounts and reports AWS sign-in expired', async () => {
    let signedIn = true;
    let changes = 0;
    const accounts: ClaudeStoredAccount[] = [
      { id: 'c1', label: 'Claude', credential: { accessToken: 'tok' } },
      { id: 'b1', label: 'Work AWS', credential: null, auto: false, bedrock: bedrockFields },
    ];
    const checked: string[] = [];
    const monitor = new BedrockSignIn({
      accounts: () => accounts,
      check: async (profile) => {
        checked.push(profile);
        return signedIn
          ? { exists: true, signedIn: true }
          : { exists: true, signedIn: false, error: 'Token has expired' };
      },
      onChange: () => changes++,
    });
    expect(monitor.signedOut('b1')).toBe(false); // not checked yet is not signed out
    await monitor.checkAll();
    expect(checked).toEqual(['work']);
    expect(monitor.error('b1')).toBeUndefined();
    signedIn = false;
    await monitor.checkAll();
    expect(monitor.signedOut('b1')).toBe(true);
    expect(monitor.error('b1')).toBe('AWS sign-in expired');
    expect(changes).toBe(2);
    await monitor.checkAll();
    expect(changes).toBe(2); // no change, no report
  });

  it('checks an account added while a pass is running', async () => {
    const accounts: ClaudeStoredAccount[] = [
      { id: 'b1', label: 'Work AWS', credential: null, bedrock: bedrockFields },
    ];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const monitor = new BedrockSignIn({
      accounts: () => accounts,
      check: async (profile) => {
        if (profile === 'work') await gate;
        return profile === 'gone'
          ? { exists: false, signedIn: null, error: 'not in the config' }
          : { exists: true, signedIn: true };
      },
      onChange: () => undefined,
    });
    const first = monitor.checkAll();
    accounts.push({
      id: 'b2',
      label: 'Gone AWS',
      credential: null,
      bedrock: { ...bedrockFields, awsProfile: 'gone' },
    });
    const second = monitor.checkAll();
    release();
    await Promise.all([first, second]);
    expect(monitor.signedOut('b2')).toBe(true);
  });
});

function chooserOn(
  accounts: HeldAccount[],
  strategy: 'priority' | 'round-robin' | 'soonest-reset' | 'least-used' = 'priority',
) {
  const directory = new AccountDirectory();
  directory.register('claude', { held: () => accounts, strategy: () => strategy });
  const ledger = new AccountLedger();
  return { ledger, chooser: new AccountChooser(directory, ledger) };
}

describe('auto', () => {
  const accounts: HeldAccount[] = [
    { id: 'a', label: 'a', connected: true },
    { id: 'off', label: 'off', connected: true, auto: false },
    { id: 'b', label: 'b', connected: true, auto: true },
  ];

  it('leaves an account with auto off out of every strategy', () => {
    for (const strategy of ['priority', 'round-robin', 'soonest-reset', 'least-used'] as const) {
      const { ledger, chooser } = chooserOn(accounts, strategy);
      ledger.mark('a', { kind: 'limit', source: 'refusal', reason: 'x' });
      ledger.mark('b', { kind: 'limit', source: 'refusal', reason: 'x' });
      expect(chooser.choose({ scope: 'claude' })).toMatchObject({ waitingOn: {} });
    }
  });

  it('a chat locked to it runs on it', () => {
    expect(chooserOn(accounts).chooser.choose({ scope: 'claude', pin: 'off' })).toMatchObject({
      account: { id: 'off' },
    });
  });
});

describe('Bedrock cap', () => {
  it('at the cap the account is limited until the first of next month, UTC', () => {
    const now = Date.UTC(2026, 10, 23, 12);
    const capped = { ...bedrockFields, spentUsd: 100 };
    expect(bedrockAtCap(capped, now)).toBe(true);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { ledger, chooser } = chooserOn([
      { id: 'b1', label: 'b1', connected: true },
      { id: 'c1', label: 'c1', connected: true },
    ]);
    ledger.mark('b1', {
      kind: 'cap',
      source: 'cap',
      reason: BEDROCK_CAP_REACHED,
      until: bedrockCapResetsAt(now),
    });
    expect(chooser.choose({ scope: 'claude' })).toMatchObject({ account: { id: 'c1' } });
    expect(ledger.get('b1')?.until).toBe(Date.UTC(2026, 11, 1));
    vi.setSystemTime(Date.UTC(2026, 11, 1));
    vi.advanceTimersByTime(Date.UTC(2026, 11, 1) - now);
    expect(chooser.choose({ scope: 'claude' })).toMatchObject({ account: { id: 'b1' } });
    vi.useRealTimers();
  });

  it('spend, cap, auto, region, prefix and label are not new keys; the credential, host or profile is', () => {
    const a = [{ id: 'b1', credential: null, bedrock: bedrockFields }];
    for (const edited of [
      { ...bedrockFields, spentUsd: 42 },
      { ...bedrockFields, monthlyCapUsd: 500 },
      { ...bedrockFields, awsRegion: 'us-east-1' },
      { ...bedrockFields, regionPrefix: 'global' as const },
    ]) {
      expect(claudeAccountsIdentity([{ id: 'b1', credential: null, bedrock: edited }])).toBe(
        claudeAccountsIdentity(a),
      );
    }
    expect(
      claudeAccountsIdentity([
        {
          id: 'b1',
          credential: null,
          auto: true,
          label: 'Renamed',
          bedrock: bedrockFields,
        } as never,
      ]),
    ).toBe(claudeAccountsIdentity(a));
    expect(
      claudeAccountsIdentity([
        { id: 'b1', credential: null, bedrock: { ...bedrockFields, awsProfile: 'other' } },
      ]),
    ).not.toBe(claudeAccountsIdentity(a));
    expect(
      claudeAccountsIdentity([
        { id: 'b1', credential: null, bedrock: { ...bedrockFields, hostId: 'h2' } },
      ]),
    ).not.toBe(claudeAccountsIdentity(a));
    const sub = [{ id: 'c1', credential: { accessToken: 'tok-1' } }];
    expect(claudeAccountsIdentity([{ id: 'c1', credential: { accessToken: 'tok-2' } }])).not.toBe(
      claudeAccountsIdentity(sub),
    );
    expect(
      claudeAccountsIdentity([
        { id: 'c1', credential: { accessToken: 'tok-1' }, auto: false } as never,
      ]),
    ).toBe(claudeAccountsIdentity(sub));
  });

  it('toggling Auto on one of three accounts reorders them but is not new keys', () => {
    const three = [
      { id: 'c2', credential: { accessToken: 'tok-2' }, auto: true },
      { id: 'c1', credential: { accessToken: 'tok-1' }, auto: true },
      { id: 'b1', credential: null, auto: true, bedrock: bedrockFields },
    ];
    // Unticking `c2` moves it after the others (the server's `placeByAuto`).
    const toggled = [three[1]!, three[2]!, { ...three[0]!, auto: false }];
    expect(claudeAccountsIdentity(toggled)).toBe(claudeAccountsIdentity(three));
    // Removing one still is.
    expect(claudeAccountsIdentity(toggled.slice(1))).not.toBe(claudeAccountsIdentity(three));
  });
});

describe('one-shot calls and backgroundAccount', () => {
  const stored: ClaudeStoredAccount[] = [
    { id: 'c1', label: 'Claude', credential: { accessToken: 'tok-c1' } },
    { id: 'b1', label: 'Work AWS', credential: null, auto: false, bedrock: bedrockFields },
    { id: 'c2', label: 'Spare', credential: { accessToken: 'tok-c2' }, auto: false },
  ];
  const logger = pino({ level: 'silent' });
  const claudeOn = (accounts: ClaudeStoredAccount[]) => {
    const signIn = { signedOut: () => false, error: () => undefined };
    const resolveOAuth = async (id?: string) => {
      const a = accounts.find((x) => x.id === id);
      return a?.credential
        ? { ok: true as const, accessToken: a.credential.accessToken }
        : { ok: false as const, reason: 'no credential' };
    };
    return {
      hasAccounts: accounts.length > 0,
      held: () => claudeHeldAccounts(accounts, { get: () => undefined }, signIn),
      usage: { get: () => undefined },
      resolveOAuth,
      credentialedIds: () => accounts.filter((a) => a.credential !== null).map((a) => a.id),
      credentialOf: async (held: HeldAccount) => {
        const a = accounts.find((x) => x.id === held.id)!;
        const bedrock = bedrockRunOf(a);
        if (bedrock) return { ok: true as const, accessToken: '', accountId: a.id, bedrock };
        const r = await resolveOAuth(a.id);
        return r.ok ? { ...r, accountId: a.id } : r;
      },
    } as unknown as ClaudeAccounts;
  };
  const shotsOn = (
    accounts: ClaudeStoredAccount[],
    background: string = BACKGROUND_ACCOUNT_AUTO,
  ) => {
    const state = createAccountState({ patchHome: dir, logger });
    const claude = claudeOn(accounts);
    state.directory.register('claude', { held: () => claude.held(), strategy: () => 'priority' });
    return {
      state,
      shots: createOneShots({ claude, state, backgroundAccount: () => background, logger }),
    };
  };
  const seen = async (only?: string, spend?: (ledger: AccountLedger) => void) => {
    const { shots, state } = shotsOn(stored, only);
    spend?.(state.ledger);
    const calls: Array<{ token: string; profile?: string }> = [];
    const run = async (token: string, bedrock?: { awsProfile: string }) => {
      calls.push({ token, ...(bedrock ? { profile: bedrock.awsProfile } : {}) });
      return 'ok';
    };
    const out =
      only === undefined
        ? await shots.runOnAccountWithCredit('title gen', run)
        : await shots.runOnBackgroundAccount('title gen', run);
    return { out, calls };
  };

  it('auto: the normal order, never an account with auto off', async () => {
    expect((await seen()).calls).toEqual([{ token: 'tok-c1' }]);
    const spent = await seen(undefined, (l) =>
      l.mark('c1', { kind: 'limit', source: 'refusal', reason: 'spent' }),
    );
    expect(spent.out).toBeNull();
    expect(spent.calls).toEqual([]);
  });

  it('a named Bedrock account runs there, on its profile, with no token', async () => {
    expect((await seen('b1')).calls).toEqual([{ token: '', profile: 'work' }]);
  });

  it('a named account runs there alone, even spent, rather than anywhere else', async () => {
    expect((await seen('c2')).calls).toEqual([{ token: 'tok-c2' }]);
    const capped = await seen('b1', (l) =>
      l.mark('b1', {
        kind: 'cap',
        source: 'cap',
        reason: BEDROCK_CAP_REACHED,
        until: Date.now() + 60_000,
      }),
    );
    expect(capped.out).toBeNull();
    expect(capped.calls).toEqual([]);
  });

  it('a named account this host does not hold runs nowhere', async () => {
    const r = await seen('elsewhere');
    expect(r.out).toBeNull();
    expect(r.calls).toEqual([]);
  });

  it('subscription-only skips Bedrock and API-key accounts even when first in order', async () => {
    const mixed: ClaudeStoredAccount[] = [
      { id: 'k1', label: 'Key', credential: { accessToken: 'sk-ant-api03-x' } },
      { id: 'b1', label: 'Work AWS', credential: null, bedrock: bedrockFields },
      { id: 'c1', label: 'Claude', credential: { accessToken: 'tok-c1' } },
    ];
    const calls: string[] = [];
    const run = async (token: string) => {
      calls.push(token);
      return 'ok';
    };
    const out = await shotsOn(mixed).shots.runOnAccountWithCredit('voice agent', run, {
      subscriptionOnly: true,
    });
    expect(out).toBe('ok');
    expect(calls).toEqual(['tok-c1']);
    const none = await shotsOn(mixed.slice(0, 2)).shots.runOnAccountWithCredit('voice agent', run, {
      subscriptionOnly: true,
    });
    expect(none).toBeNull();
  });
});
