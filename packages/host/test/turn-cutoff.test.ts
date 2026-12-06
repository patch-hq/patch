// A turn cut off with its machine (spec/12 § Continue, plan decision 22): the
// real turn runner and a fake claude are killed outright, as a reboot would,
// and the host that comes back shows the chat Interrupted and sends nothing.
// Continue then sends one visible message; the original prompt reaches the
// provider and the record once.

import { lastFacts } from './serverView.js';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import {
  agentPidFor,
  DurableTurn,
  detachDurableTurns,
  inspectTurn,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const PROMPT = 'long job';

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Runs each turn through a real DurableTurn runner and the fake claude. */
function fakeClaudeBackend(prompts: string[]): SdkBackend {
  return {
    async *run(opts): AsyncGenerator<SdkEnvelope> {
      prompts.push(opts.prompt);
      if (!opts.durableTurn) throw new Error('test backend needs a durable turn');
      const turn = new DurableTurn(opts.durableTurn);
      const proc = turn.spawn({
        command: process.execPath,
        args: [resolve(here, 'fixtures/fake-claude.mjs')],
        cwd: opts.cwd,
        env: { ...process.env },
        signal: new AbortController().signal,
      });
      const queue: Array<Record<string, unknown>> = [];
      let buf = '';
      let ended = false;
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (c: string) => {
        buf += c;
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const msg = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
          turn.plan(msg);
          queue.push(msg);
          buf = buf.slice(nl + 1);
          nl = buf.indexOf('\n');
        }
      });
      proc.once('exit', () => (ended = true));
      const send = (o: unknown): void => void proc.stdin.write(`${JSON.stringify(o)}\n`);
      send({
        type: 'control_request',
        request_id: 'init',
        request: { subtype: 'initialize', hooks: null },
      });
      send({ type: 'user', message: { role: 'user', content: opts.prompt } });
      for (;;) {
        const msg = queue.shift();
        if (!msg) {
          if (ended) break;
          await sleep(10);
          continue;
        }
        if (msg['type'] === 'assistant') {
          yield { type: 'assistant', content: String(msg['text']), sessionId: 'sess' };
        } else if (msg['type'] === 'result') {
          yield { type: 'result', sessionId: 'sess' };
        }
      }
      turn.release();
    },
  };
}

let home: string;
let events: WireEvent[];

function host(backend: SdkBackend, cfg: DurableTurnConfig): Daemon {
  return new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend,
    accountService: fakeAccountService(),
    durableTurns: cfg,
    emit: (e) => void events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
}

afterEach(() => {
  resetDurableTurnsForTest();
});

const userMessages = (): string[] =>
  events.flatMap((e) => (e.type === 'chat.message' && e.role === 'user' ? [e.content] : []));

describe('a turn whose runner died with its machine', () => {
  it('is Interrupted with nothing sent, and Continue sends one visible message', async () => {
    home = mkdtempSync(join('/tmp', 'tc-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'tcf-')));
    mkdirSync(folder, { recursive: true });
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const prompts: string[] = [];

    const first = host(fakeClaudeBackend(prompts), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: PROMPT });
    await until(() => inspectTurn(cfg, chatId)?.state === 'live', 'the turn to be running');
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    const agent = agentPidFor(cfg, chatId)!;
    const runner = (
      JSON.parse(readFileSync(join(cfg.turnsDir, chatId, 'runner.json'), 'utf8')) as {
        pid: number;
      }
    ).pid;

    // The machine goes down: runner, claude and host all die.
    detachDurableTurns();
    process.kill(runner, 'SIGKILL');
    process.kill(agent, 'SIGKILL');
    await until(() => inspectTurn(cfg, chatId)?.state === 'lost', 'the turn to be lost');
    resetDurableTurnsForTest();

    const second = host(fakeClaudeBackend(prompts), cfg);
    second.startup.hydrate();
    await sleep(300);

    expect(prompts).toEqual([PROMPT]);
    expect(lastFacts(events, chatId)).toMatchObject({ interrupted: true });

    expect(await second.continueChat(chatId)).toBe(true);
    await until(() => prompts.length === 2, 'the Continue to reach the provider');
    expect(prompts).toEqual([PROMPT, 'Continue']);
    expect(userMessages()).toEqual([PROMPT, 'Continue']);
    // A second Continue (another surface) does nothing.
    expect(await second.continueChat(chatId)).toBe(false);
    await sleep(100);
    expect(prompts).toEqual([PROMPT, 'Continue']);
  }, 60000);
});
