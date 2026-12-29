import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { CodexSessions } from '../src/codexSessions.js';
import { CodexBackend, codexTurnHolding, codexTurnToLeaveOut } from '../src/codexBackend.js';
import type { SdkEnvelope } from '../src/sdkBackend.js';
import { FakeAppServer, until } from './helpers/fakeAppServer.js';

// A fork names the entry the new branch keeps through by the id the record
// holds for it (an item id). Codex forks at whole turns, so the adapter asks
// Codex which turn holds that item.
const TURNS = [
  { id: 't1', items: [{ id: 'u1' }, { id: 'a1' }] },
  { id: 't2', items: [{ id: 'u2' }, { id: 'call-2' }, { id: 'a2' }] },
];

describe('codexTurnHolding', () => {
  it('finds the turn that holds an item', () => {
    expect(codexTurnHolding(TURNS, 'a1')).toBe('t1');
    expect(codexTurnHolding(TURNS, 'call-2')).toBe('t2');
  });

  it('fails loudly for an item the thread does not hold', () => {
    expect(() => codexTurnHolding(TURNS, 'nope')).toThrow(/not in this Codex thread/);
  });
});

describe('codexTurnToLeaveOut', () => {
  const said = (clientId: string) => ({ type: 'userMessage', id: `i-${clientId}`, clientId });
  const answer = { type: 'agentMessage', id: 'a' };

  it('is the first of the refused turns the thread ends in', () => {
    const turns = [
      { id: 't1', items: [said('u1'), answer] },
      { id: 't2', items: [said('u2')] },
      { id: 't3', items: [said('u3')] },
    ];
    expect(codexTurnToLeaveOut(turns, ['u2', 'u3'])).toBe('t2');
    expect(codexTurnToLeaveOut(turns.slice(1), ['u2', 'u3'])).toBe('t2');
  });

  it('is none when the last turn said something, or was not one of them', () => {
    expect(
      codexTurnToLeaveOut([{ id: 't1', items: [said('u1'), answer] }], ['u1']),
    ).toBeUndefined();
    expect(codexTurnToLeaveOut([{ id: 't1', items: [said('u1')] }], ['u2'])).toBeUndefined();
    expect(codexTurnToLeaveOut([], ['u1'])).toBeUndefined();
  });
});

describe('CodexSessions.pathIn', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-codex-path-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const place = 'sessions/2026/12/29/rollout-th.jsonl';
  const written = join(root, 'a', place);
  mkdirSync(dirname(written), { recursive: true });
  writeFileSync(written, 'one\n');
  const sessions = new CodexSessions(join(root, 'kept'));
  sessions.begin('codex-th', written);

  it('is where it was written, in the home that wrote it', () => {
    expect(sessions.pathIn(join(root, 'a'), 'codex-th')).toBe(written);
  });

  it('is the same file, in any other home', () => {
    const own = sessions.pathIn(join(root, 'b'), 'codex-th')!;
    expect(own).toBe(join(root, 'b', place));
    appendFileSync(own, 'two\n');
    expect(readFileSync(written, 'utf8')).toBe('one\ntwo\n');
    expect(sessions.pathIn(join(root, 'b'), 'codex-th')).toBe(own);
  });

  it('replaces another copy the home holds', () => {
    const other = join(root, 'c', place);
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, 'old\n');
    expect(readFileSync(sessions.pathIn(join(root, 'c'), 'codex-th')!, 'utf8')).toBe('one\ntwo\n');
    expect(readdirSync(dirname(other))).toEqual(['rollout-th.jsonl']);
  });

  it('is what Codex said, when that file is gone', () => {
    sessions.begin('codex-gone', '/codex/sessions/gone.jsonl');
    expect(sessions.pathIn(join(root, 'b'), 'codex-gone')).toBe('/codex/sessions/gone.jsonl');
  });
});

describe('Codex fork', () => {
  it('forks the prior thread through the turn holding the recorded entry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-codex-fork-'));
    try {
      const sessions = new CodexSessions(root);
      sessions.begin('codex-parent', '/codex/parent.jsonl');
      const server = new FakeAppServer();
      server.thread = 'child';
      server.replies['thread/resume'] = () => ({ thread: { id: 'parent', turns: TURNS } });
      server.replies['thread/fork'] = () => ({
        thread: { id: 'child', path: '/codex/child.jsonl' },
      });
      const accounts: any = {
        chosen: (id: string) => id,
        processClient: async () => server,
        releaseClient: async (c: FakeAppServer) => c.close(),
      };
      const events: SdkEnvelope[] = [];
      const run = (async () => {
        for await (const e of new CodexBackend(accounts, sessions).run({
          prompt: 'again',
          cwd: root,
          chatId: 'c',
          model: 'gpt',
          permissionMode: 'acceptEdits',
          oauthAccessToken: '',
          accountId: 'a',
          abortController: new AbortController(),
          resumeSessionId: 'codex-parent',
          fork: { throughNativeId: 'a1' },
        } as any))
          events.push(e);
      })();
      await until(() => server.turn !== undefined, 'the turn on the fork');
      server.finish();
      await run;
      const [fork] = server.callsTo('thread/fork');
      expect(fork).toMatchObject({
        threadId: 'parent',
        path: '/codex/parent.jsonl',
        lastTurnId: 't1',
      });
      expect(events[0]).toEqual({ type: 'system', sessionId: 'codex-child' });
      expect(sessions.hasSession({ sessionId: 'codex-child' })).toBe(true);
      expect(sessions.providerPath('codex-child')).toBe('/codex/child.jsonl');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
