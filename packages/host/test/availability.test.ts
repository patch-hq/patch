// Provider reachability and host state, and Q1 composed over the three owners.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAvailability,
  HostAvailability,
  ProviderReachability,
} from '../src/availability/index.js';
import {
  AccountChooser,
  AccountDirectory,
  type HeldAccount,
} from '../src/accounts/accountChoice.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import { CredentialUnanswered } from '../src/credentialBroker.js';
import { recordRefusal } from '../src/accounts/refusal.js';
import type { ProviderAdapters } from '../src/providerAdapters.js';

const ORIGIN = 'https://api.anthropic.com';
const dropped = new Error('fetch failed (ECONNRESET)');
const refusedForGood = new Error('invalid request');

function reachability(o: { link: boolean; reachable: boolean }) {
  const state = { ...o, now: 1_000_000 };
  const r = new ProviderReachability({
    isLinkOnline: () => state.link,
    serverOrigin: () => 'https://patch.test',
    reachable: async () => state.reachable,
    now: () => state.now,
  });
  return { r, state };
}

afterEach(() => vi.useRealTimers());

describe('provider reachability', () => {
  it('no network waits for the link with no time limit, and the link coming back ends it', async () => {
    const { r, state } = reachability({ link: false, reachable: false });
    const changed = vi.fn();
    r.onChange(changed);
    expect(await r.noteFailure(ORIGIN, dropped)).toBe(true);
    expect(r.answer(ORIGIN)).toEqual({ kind: 'wait', reason: { kind: 'network' } });
    state.link = true;
    r.noteLinkUp();
    expect(r.answer(ORIGIN)).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("a failure of the machine's own files is never a reachability failure, even when the probe fails", async () => {
    const { r } = reachability({ link: true, reachable: false });
    const lock = new Error("ENOENT: no such file or directory, lstat '/home/u/.claude.json.lock'");
    expect(await r.noteFailure(ORIGIN, lock)).toBe(false);
    expect(await r.noteFailure(ORIGIN, Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(
      false,
    );
    expect(r.answer(ORIGIN)).toBeUndefined();
  });

  it('an outage with the link up backs off 5s doubling to 5min, and any answer ends it for everyone', async () => {
    vi.useFakeTimers();
    const { r, state } = reachability({ link: true, reachable: false });
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) {
      await r.noteFailure(ORIGIN, dropped);
      const answer = r.answer(ORIGIN);
      expect(answer).toMatchObject({
        kind: 'wait',
        reason: { kind: 'outage', provider: ORIGIN, attempt: i + 1, unreachable: true },
      });
      waits.push((answer as { until: number }).until - state.now);
      state.now += waits.at(-1)!;
      expect(r.answer(ORIGIN)).toBeUndefined();
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 300, 300, 300].map((s) => s * 1000));
    await r.noteFailure(ORIGIN, dropped);
    const changed = vi.fn();
    r.onChange(changed);
    r.noteAnswer(ORIGIN);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(r.answer(ORIGIN)).toBeUndefined();
  });

  it('the backoff timer fires onChange once, when the wait is over', async () => {
    vi.useFakeTimers();
    const { r } = reachability({ link: true, reachable: true });
    const changed = vi.fn();
    r.onChange(changed);
    await r.noteFailure(ORIGIN, Object.assign(new Error('overloaded'), { code: 'ECONNRESET' }));
    vi.advanceTimersByTime(5_000);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('a failure that is not about reachability is not taken', async () => {
    const { r } = reachability({ link: true, reachable: true });
    expect(await r.noteFailure(ORIGIN, refusedForGood)).toBe(false);
    expect(r.answer(ORIGIN)).toBeUndefined();
  });

  it('a thousand chats asking add no state: the answer is the origin’s', async () => {
    vi.useFakeTimers();
    const { r } = reachability({ link: true, reachable: false });
    await r.noteFailure(ORIGIN, dropped);
    for (let i = 0; i < 1000; i++) expect(r.answer(ORIGIN)?.kind).toBe('wait');
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe('host state', () => {
  const folder = mkdtempSync(`${tmpdir()}/avail-host-`);
  const host = (awake: () => boolean, advice: string | null = null) =>
    new HostAvailability({
      darkWake: { isFullyAwake: async () => awake() },
      folderAdvice: async () => advice,
    });

  it('a folder that is gone, or that macOS will not let the host read, is never', async () => {
    expect(await host(() => true).answer(`${folder}/gone`)).toMatchObject({
      kind: 'never',
      error: { code: 'folder_missing' },
    });
    expect(await host(() => true, 'grant Full Disk Access').answer(folder)).toMatchObject({
      kind: 'never',
      error: { message: 'grant Full Disk Access' },
    });
  });

  it('a dark wake waits, polling once for all chats every 15s, and fires onChange on waking', async () => {
    vi.useFakeTimers({ now: 5_000 });
    let awake = false;
    const h = host(() => awake);
    const changed = vi.fn();
    h.onChange(changed);
    for (let i = 0; i < 50; i++) {
      expect(await h.answer(folder)).toEqual({
        kind: 'wait',
        reason: { kind: 'darkWake', since: 5_000 },
      });
    }
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(changed).not.toHaveBeenCalled();
    awake = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await h.answer(folder)).toBeUndefined();
  });
});

describe('canRun composed over the chooser', () => {
  const MODEL = 'claude-fable-5-2';
  const RESETS = Date.now() + 30 * 24 * 60 * 60_000;
  const rejected = { kind: 'rate_limit', status: 'rejected', resetsAt: RESETS };

  function build(accounts: HeldAccount[], o: { awake?: () => boolean } = {}) {
    const directory = new AccountDirectory();
    directory.register('claude', {
      held: () => accounts,
      strategy: () => 'priority',
      elsewhere: (id) => (id === 'away' ? 'Bedrock account on another host' : undefined),
    });
    const ledger = new AccountLedger({ poolOf: (id) => directory.poolOf(id) });
    const { r } = reachability({ link: true, reachable: true });
    const credentials: Array<{ model: string | undefined; chosen?: string }> = [];
    const adapters = {
      claude: {
        accountScope: () => 'claude',
        resolveCredential: async (
          model: string | undefined,
          turn?: { chosenAccountId?: string },
        ) => {
          credentials.push({
            model,
            ...(turn?.chosenAccountId ? { chosen: turn.chosenAccountId } : {}),
          });
          return { ok: true, accessToken: 'tok' } as const;
        },
      },
    } as unknown as ProviderAdapters;
    const q = createAvailability({
      chooser: new AccountChooser(directory, ledger),
      directory,
      ledger,
      adapters,
      accounts: { limitInfo: () => undefined, routing: () => undefined },
      reachability: r,
      host: host(o.awake ?? (() => true)),
    });
    return { q, ledger, r, credentials };
  }
  const held = (id: string, extra: Partial<HeldAccount> = {}): HeldAccount => ({
    id,
    label: id.toUpperCase(),
    connected: true,
    ...extra,
  });
  const req = (extra = {}) => ({ chatId: 'c', model: MODEL, folder: tmp(), ...extra });

  it('a server that has not answered holds a turn that will ask it, and no other', async () => {
    const { q, r } = build([held('one', { server: true })]);
    await r.noteFailure(r.server, new CredentialUnanswered());
    expect(await q.canRun(req())).toMatchObject({
      kind: 'wait',
      reason: { kind: 'outage', server: true },
    });
    const bedrock = build([held('bedrock')]);
    await bedrock.r.noteFailure(bedrock.r.server, new CredentialUnanswered());
    expect(await bedrock.q.canRun(req())).toEqual({ kind: 'go', accountId: 'bedrock' });
  });

  it('the bug: a model-credit refusal then a probe that does not measure it still waits, with the real reason', async () => {
    const { q, ledger } = build([held('one')]);
    recordRefusal(ledger, 'one', 'Fable 5.2 requires usage credits', rejected, undefined, MODEL);
    // 650ms later the probe reads the windows healthy.
    ledger.creditSeen('one', Date.now() + 650, ['session', 'week', 'unscoped']);

    const answer = await q.canRun(req());
    expect(answer).toMatchObject({
      kind: 'wait',
      until: RESETS,
      reason: {
        kind: 'limit',
        needsPerson: false,
        limit: { accountId: 'one', resetsAt: RESETS, message: 'Fable 5.2 requires usage credits' },
      },
    });
    // Another model runs on the same account; the user's resume allows one real attempt.
    expect(await q.canRun(req({ model: 'claude-haiku-5-5' }))).toEqual({
      kind: 'go',
      accountId: 'one',
    });
    ledger.forgetMarks(['one']);
    expect(await q.canRun(req())).toEqual({ kind: 'go', accountId: 'one' });
  });

  it('switching the model while waiting: the same question is answered for the new model', async () => {
    const { q, ledger } = build([held('one')]);
    recordRefusal(ledger, 'one', 'needs credits', rejected, undefined, MODEL);
    expect((await q.canRun(req())).kind).toBe('wait');
    expect(await q.canRun(req({ model: 'claude-opus-5-5' }))).toEqual({
      kind: 'go',
      accountId: 'one',
    });
  });

  it('a signed-out account waits for a sign-in; a pin held on another host is never', async () => {
    const { q } = build([held('one', { connected: false, signedOut: 'One is signed out.' })]);
    expect(await q.canRun(req())).toMatchObject({
      kind: 'wait',
      reason: { kind: 'signedOut', text: 'One is signed out.' },
    });
    expect(await q.canRun(req({ pinnedAccountId: 'away' }))).toMatchObject({
      kind: 'never',
      error: { code: 'account_not_found' },
    });
  });

  it('asks the host first, then the provider, then the accounts, and hands the credential lookup the account', async () => {
    let awake = true;
    const { q, r, credentials } = build([held('one')], { awake: () => awake });
    expect(await q.canRun(req())).toEqual({ kind: 'go', accountId: 'one' });
    await q.credentialFor(req(), 'one');
    expect(credentials).toEqual([{ model: MODEL, chosen: 'one' }]);
    await r.noteFailure('https://api.anthropic.com', dropped);
    expect((await q.canRun(req())).kind).toBe('wait');
    awake = false;
    expect(await q.canRun(req())).toMatchObject({ reason: { kind: 'darkWake' } });
  });

  it('onChange hears all three owners and stops when unsubscribed', () => {
    const { q, ledger, r } = build([held('one')]);
    const heard = vi.fn();
    const off = q.onChange(heard);
    ledger.mark('one', { kind: 'limit', source: 'refusal', reason: 'x' });
    r.noteLinkUp();
    expect(heard).toHaveBeenCalledTimes(2);
    off();
    r.noteLinkUp();
    ledger.mark('two', { kind: 'limit', source: 'refusal', reason: 'x' });
    expect(heard).toHaveBeenCalledTimes(2);
  });
});

function tmp(): string {
  return mkdtempSync(`${tmpdir()}/avail-folder-`);
}
function host(awake: () => boolean) {
  return new HostAvailability({
    darkWake: { isFullyAwake: async () => awake() },
    folderAdvice: async () => null,
  });
}
