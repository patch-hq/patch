// A side branch's turn fails by the same decision as the chat's own (`decideFailure`): a passing cause waits and
// carries on that branch's session, a permanent one fails with its name, and one nothing names is logged as unclassified.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';
import type { ChatBranchesEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { readBack } from './helpers/readBack.js';
import { sideAt } from './forkPointFromLog.js';

function setup(failure: Error, net = { up: false }, opts: { link?: boolean; fails?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-sidefail-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-sidefail-f-'));
  mkdirSync(folder, { recursive: true });
  const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-sidefail-p-'));
  const sdk = createMockSdkBackend({ claudeProjectsRoot: projectsRoot });
  const prompts: string[] = [];
  const run = sdk.run.bind(sdk);
  let failures = 0;
  sdk.run = (o) => {
    prompts.push(o.prompt);
    if (o.prompt.includes('side question') && failures < (opts.fails ?? 1)) {
      failures += 1;
      return (async function* () {
        throw failure;
      })();
    }
    return run(o);
  };
  const logs: Array<Record<string, unknown>> = [];
  const logger = pino(
    { level: 'info' },
    new Writable({
      write(chunk, _enc, cb) {
        logs.push(JSON.parse(String(chunk)));
        cb();
      },
    }),
  );
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger,
    generateChatId: () => 'chat-1',
    providerReachable: async () => net.up,
    isLinkOnline: () => opts.link === true,
    retryDelayMs: () => 20,
  });
  return { daemon, events, folder, prompts, logs, net };
}

async function sideTurn(t: ReturnType<typeof setup>) {
  const { daemon, events, folder } = t;
  const chatId = await daemon.spawner.spawn({ folder });
  await daemon.pump.sendInput({ chatId, message: 'first question', localId: 'l1' });
  const first = readBack(daemon, chatId, {}).find(
    (e) => e.type === 'chat.message' && e.role === 'assistant',
  )!;
  await sideAt(daemon, {
    chatId,
    seq: (first as { seq: number }).seq,
    message: 'side question',
    localId: 's1',
  });
  const branches = events.filter((e): e is ChatBranchesEvent => e.type === 'chat.branches').at(-1)!;
  const branchId = branches.branches[1]!.branchId;
  const replay = (): WireEvent[] => readBack(daemon, chatId, { branchId });
  return { chatId, branchId, replay, errors: () => errorsOf(daemon, chatId, branchId) };
}

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
/** The errors a branch's turns ended with, as the record holds them (a `chat.error` is not itself logged). */
const errorsOf = (daemon: Daemon, chatId: string, branchId?: string) =>
  daemon.chatEvents
    .recordForImport(chatId)
    .flatMap((e) =>
      e.type === 'chat.turn_ended' && e.error && (branchId === undefined || e.branchId === branchId)
        ? [e.error]
        : [],
    );
const assistantTexts = (events: WireEvent[]): string[] =>
  events.flatMap((e) => (e.type === 'chat.message' && e.role === 'assistant' ? [e.content] : []));

describe('a side branch turn that fails', () => {
  it('with no network at all waits for an event, with no timer, and then goes on, on its own branch', async () => {
    const t = setup(new Error('API Error: getaddrinfo ENOTFOUND api.anthropic.com'));
    const { replay, errors, chatId } = await sideTurn(t);
    await settle();
    expect(errors()).toEqual([]);
    expect(t.prompts.filter((p) => p.includes('side question'))).toHaveLength(1);
    const before = assistantTexts(replay()).length;

    t.net.up = true;
    await settle(300);
    expect(t.prompts.filter((p) => p.includes('side question'))).toHaveLength(1);
    t.daemon.parks.lookForConnection();
    await settle(300);
    expect(t.prompts.filter((p) => p.includes('side question'))).toHaveLength(2);
    expect(assistantTexts(replay()).length).toBeGreaterThan(before);
    expect(errors()).toEqual([]);
    expect(errorsOf(t.daemon, chatId)).toEqual([]);
    t.daemon.shutdown();
  });

  it('with the server link up, backs off and goes on by itself once the provider answers', async () => {
    const t = setup(
      new Error('API Error: getaddrinfo ENOTFOUND api.anthropic.com'),
      { up: false },
      { link: true, fails: 3 },
    );
    const { replay, errors } = await sideTurn(t);
    await settle(60);
    // Still unreachable: it looked again and kept waiting, never failing.
    expect(errors()).toEqual([]);
    expect(t.prompts.filter((p) => p.includes('side question')).length).toBeGreaterThan(1);
    t.net.up = true;
    await settle(300);
    expect(assistantTexts(replay()).length).toBeGreaterThan(1);
    expect(errors()).toEqual([]);
    t.daemon.shutdown();
  });

  it('is tried three times in all when nothing names the cause, then fails naming it', async () => {
    const t = setup(new Error('something nobody has seen'), { up: true }, { fails: 9 });
    const { errors } = await sideTurn(t);
    await settle(400);
    expect(t.prompts.filter((p) => p.includes('side question'))).toHaveLength(3);
    expect(errors()).toHaveLength(1);
    expect(errors()[0]!.message).toContain('nobody has seen');
    t.daemon.shutdown();
  });

  it('fails with its name on a provider refusal (400), and does not wait', async () => {
    const t = setup(
      new TurnFailedError('API Error: 400 invalid_request_error', undefined, false, true),
      { up: true },
    );
    const { errors } = await sideTurn(t);
    await settle(300);
    expect(errors().map((e) => e.code)).toEqual(['sdk_error']);
    expect(errors()[0]!.message).toContain('400');
    expect(t.prompts.filter((p) => p.includes('side question'))).toHaveLength(1);
    expect(t.logs.some((l) => l['unclassified'] === true)).toBe(false);
    t.daemon.shutdown();
  });

  it('is logged as unclassified when nothing names the cause, and still fails', async () => {
    const t = setup(new Error('something nobody has seen'), { up: true }, { fails: 9 });
    const { errors } = await sideTurn(t);
    await settle(400);
    expect(errors()).toHaveLength(1);
    const logged = t.logs.find((l) => l['unclassified'] === true);
    expect(logged).toMatchObject({ level: 50, provider: expect.any(String) });
    expect(String((logged!['err'] as { message: string }).message)).toContain('nobody has seen');
    t.daemon.shutdown();
  });
});
