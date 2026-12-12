// A turn whose provider cannot be reached waits for the connection and then goes on by itself.
// On 11 Dec 2026 the Mac lost its Wi-Fi for two hours; every turn that tried to run failed with
// "API Error: Connection refused" and sat errored, waiting for someone to press Continue.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { passingCause } from '../src/chat/failure.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { lastFacts } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const REFUSED =
  'Claude Code returned an error result: API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)';

/** The first run fails as the provider being unreachable did; every later one answers. */
function failsOnce(prompts: string[], message = REFUSED): SdkBackend {
  return withSessions({
    run: (o): AsyncGenerator<SdkEnvelope> => {
      prompts.push(o.prompt);
      const first = prompts.length === 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (first) throw new Error(message);
        yield { type: 'assistant', content: 'done', sessionId: 's1' };
        yield { type: 'result', sessionId: 's1' };
      }
      return gen();
    },
  });
}

function setup(
  home = mkdtempSync(join(tmpdir(), 'patch-conn-wait-')),
  prompts: string[] = [],
  net = { up: false, looks: 0 },
  message = REFUSED,
) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-conn-wait-f-')));
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: failsOnce(prompts, message),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    providerReachable: async () => {
      net.looks += 1;
      return net.up;
    },
  });
  return { daemon, events, prompts, net, folder, home };
}

const settle = () => new Promise((r) => setTimeout(r, 50));
const errorsOn = (events: WireEvent[]) => events.filter((e) => e.type === 'chat.error');

describe('a turn whose provider cannot be reached', () => {
  it('waits for the connection instead of failing, and says so', async () => {
    const { daemon, events, prompts, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'plan the porch lights', localId: 'l1' });
    await settle();
    expect(prompts).toHaveLength(1);
    expect(errorsOn(events)).toEqual([]);
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(true);
    expect(lastFacts(events, chatId)).toMatchObject({ waitingForConnection: true, failed: null });
    daemon.shutdown();
  });

  it('goes on once by itself when the provider answers, with the message sent once more only because it never arrived', async () => {
    const { daemon, events, prompts, net, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'plan the porch lights', localId: 'l1' });
    await settle();

    daemon.parks.lookForConnection();
    await settle();
    expect(prompts).toHaveLength(1);
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(true);

    net.up = true;
    daemon.parks.lookForConnection();
    await settle();
    expect(prompts).toEqual(['plan the porch lights', 'plan the porch lights']);
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(false);
    expect(errorsOn(events)).toEqual([]);
    expect(lastFacts(events, chatId)?.waitingForConnection).toBeUndefined();
    const users = events.filter(
      (e) => e.type === 'chat.message' && e.chatId === chatId && e.role === 'user',
    );
    expect(users).toHaveLength(1);
    daemon.shutdown();
  });

  it('is still waiting after a host restart, and goes on when the provider answers', async () => {
    const first = setup();
    const chatId = await first.daemon.spawner.spawn({ folder: first.folder });
    await first.daemon.pump.sendInput({ chatId, message: 'plan the porch lights', localId: 'l1' });
    await settle();
    first.daemon.shutdown();

    const second = setup(first.home, first.prompts, first.net);
    second.daemon.startup.hydrate();
    second.daemon.parks.releaseRestored();
    expect(second.daemon.recovery.parkedOnConnection(chatId)).toBe(true);
    second.net.up = true;
    second.daemon.parks.lookForConnection();
    await settle();
    expect(second.prompts).toEqual(['plan the porch lights', 'plan the porch lights']);
    expect(second.daemon.recovery.parkedOnConnection(chatId)).toBe(false);
    second.daemon.shutdown();
  });
});

describe('a turn the provider cannot take just now', () => {
  const cases: Array<[string, string]> = [
    [
      'a lookup that finds no host (ENOTFOUND), even if the provider answers a moment later',
      'Claude Code returned an error result: API Error: getaddrinfo ENOTFOUND api.anthropic.com',
    ],
    [
      'a provider that is overloaded (529)',
      'Claude Code returned an error result: API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    ],
    [
      'a provider that is down (503)',
      'Claude Code returned an error result: API Error: 503 Service Unavailable',
    ],
  ];
  for (const [name, message] of cases) {
    it(`waits, and goes on by itself, on ${name}`, async () => {
      const net = { up: true, looks: 0 };
      const { daemon, events, prompts, folder } = setup(undefined, [], net, message);
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.pump.sendInput({ chatId, message: 'plan the porch lights', localId: 'l1' });
      await settle();
      expect(errorsOn(events)).toEqual([]);
      expect(daemon.recovery.parkedOnConnection(chatId)).toBe(true);
      daemon.parks.lookForConnection();
      await settle();
      expect(prompts).toHaveLength(2);
      expect(daemon.recovery.parkedOnConnection(chatId)).toBe(false);
      expect(errorsOn(events)).toEqual([]);
      daemon.shutdown();
    });
  }

  it('fails on a request the provider refuses for good (400), however the network is', async () => {
    const net = { up: true, looks: 0 };
    const { daemon, events, folder } = setup(
      undefined,
      [],
      net,
      'Claude Code returned an error result: API Error: 400 invalid_request_error',
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'plan the porch lights', localId: 'l1' });
    await settle();
    expect(daemon.recovery.parkedOnConnection(chatId)).toBe(false);
    expect(errorsOn(events)).toHaveLength(1);
    daemon.shutdown();
  });
});

describe('the words that name a cause that passes', () => {
  it.each([
    'getaddrinfo ENOTFOUND api.openai.com',
    'ChatGPT process exited: fetch failed',
    'stream disconnected: connect ECONNREFUSED 127.0.0.1:443',
    'API Error: 529 overloaded_error',
    'Server error 503 Service Unavailable',
  ])('%s waits', (m) => expect(passingCause(m)).toBe(true));
  it.each([
    'API Error: 400 invalid_request_error',
    'You have hit your usage limit',
    'permission denied',
  ])('%s does not', (m) => expect(passingCause(m)).toBe(false));
});
