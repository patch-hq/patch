// A host holds no credential (spec/10 § Credentials on a host): from protocol 21
// the snapshot names what the account has and carries no value, one credential is
// handed over per request, and a host that has spoken 21 is never sent them again.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CredentialRequestEvent, WireEvent } from '@patch/wire';
import { SharedSettingsService } from '../src/shared-settings/service.js';
import { memoryKeyStore } from './helpers/key-store.js';
import { hostAsksWithNoHost } from './helpers/host-asks.js';

const CLAUDE = 'sk-ant-oat01-fake-claude-token-for-tests';
const GROQ = 'gsk_fake_groq_key_for_tests_1234';

let dir: string;
let protocol: number;
let sent: Array<{ hostId: string; event: WireEvent }>;
let service: SharedSettingsService;

const make = () =>
  new SharedSettingsService({
    hostName: (id) => id,
    hostGone: (id) => `${id} is offline`,
    hostAsks: hostAsksWithNoHost(),
    dataDir: dir,
    keyStore: memoryKeyStore(dir),
    sendToHost: (hostId, event) => void sent.push({ hostId, event }),
    hostProtocol: () => protocol,
    onlineHostIds: () => [],
    chatHost: (chatId) => (chatId === 'theirs' ? 'other' : 'd1'),
    broadcast: () => undefined,
    validateClaude: async () => ({ kind: 'valid' }),
    keyCheckFetch: async () => new Response('{}', { status: 200 }),
  });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'patch-held-'));
  protocol = 21;
  sent = [];
  service = make();
  await service.addClaude(CLAUDE, 'Work');
  service.setProviderKey('groq', GROQ);
});
afterEach(() => {
  service.close();
  rmSync(dir, { recursive: true, force: true });
});

const lastSnapshot = () =>
  sent
    .map((s) => s.event)
    .filter((e) => e.type === 'settings.snapshot')
    .at(-1)!;

const ask = async (over: Partial<CredentialRequestEvent>, fromHost = 'd1') => {
  const requestId = `r${sent.length}`;
  service.handleHostEvent(
    {
      type: 'credential.request',
      requestId,
      hostId: fromHost,
      kind: 'providerKey',
      id: 'groq',
      purpose: 'test',
      ...over,
    },
    fromHost,
  );
  return vi.waitFor(() => {
    const reply = sent.find(
      (s) => s.event.type === 'credential.response' && s.event.requestId === requestId,
    );
    expect(reply?.hostId).toBe(fromHost);
    return reply!.event as Extract<WireEvent, { type: 'credential.response' }>;
  });
};

describe('what a protocol 21 host is sent', () => {
  it('names each account and key and carries no value', () => {
    service.hostOnline('d1');
    const snapshot = lastSnapshot();
    expect(JSON.stringify(snapshot)).not.toContain(CLAUDE);
    expect(JSON.stringify(snapshot)).not.toContain(GROQ);
    expect(snapshot).toMatchObject({
      secrets: { claude: [], codex: [], providerKeys: {} },
      held: { claude: [{ label: 'Work', connected: true }], providerKeys: [{ id: 'groq' }] },
    });
  });

  it('stays without values after it claims an older protocol, and after a restart', () => {
    service.hostOnline('d1');
    protocol = 20;
    service.hostOnline('d1');
    expect(JSON.stringify(lastSnapshot())).not.toContain(CLAUDE);
    service.close();
    service = make();
    service.hostOnline('d1');
    expect(JSON.stringify(lastSnapshot())).not.toContain(CLAUDE);
  });

  it('an older host is sent the values until it updates', () => {
    protocol = 20;
    service.hostOnline('old');
    expect(JSON.stringify(lastSnapshot())).toContain(CLAUDE);
  });
});

describe('the account’s MCP servers', () => {
  const servers = [
    {
      name: 'files',
      enabled: true,
      voice: false,
      voiceOff: [],
      command: 'run-files',
      args: ['--key', 'secret-in-args'],
      env: { TOKEN: 'secret-in-env' },
    },
    {
      name: 'home',
      enabled: true,
      voice: false,
      voiceOff: [],
      url: 'https://ha.example.com/mcp/secret-in-url',
    },
  ];

  it('reach a protocol 21 host as stand-ins, and whole only when asked for by name', async () => {
    service.update({ harnessMcpServers: servers });
    service.setMcpToken('https://ha.example.com/mcp/secret-in-url', 'secret-token');
    service.hostOnline('d1');
    const snapshot = JSON.stringify(lastSnapshot());
    expect(snapshot).not.toMatch(/secret-|run-files|ha\.example\.com/);
    const reply = await ask({ kind: 'mcpServer', id: 'files' });
    expect(JSON.parse(reply.value!)).toEqual(servers[0]);
  });
});

describe('asking for one credential', () => {
  it('hands over the one asked for', async () => {
    expect((await ask({})).value).toBe(GROQ);
  });

  it('refuses a request naming another host, a chat on another host, and an unknown id', async () => {
    for (const reply of [
      await ask({ hostId: 'other' }),
      await ask({ chatId: 'theirs' }),
      await ask({ id: 'deepgram' }),
    ]) {
      expect(reply.value).toBeUndefined();
      expect(reply.error).toBeTruthy();
    }
  });
});

describe('the shared Claude Code settings', () => {
  const text = JSON.stringify({ env: { TOKEN: 'secret-in-env' }, cleanupPeriodDays: 7 });

  it('reach a protocol 21 host without their env, which is asked for', async () => {
    service.update({ claudeSettingsJson: text });
    service.hostOnline('d1');
    const snapshot = JSON.stringify(lastSnapshot());
    expect(snapshot).not.toContain('secret-in-env');
    expect(snapshot).toContain('cleanupPeriodDays');
    expect(lastSnapshot()).toHaveProperty('held.claudeEnv.rev');
    const reply = await ask({ kind: 'claudeEnv', id: 'claudeEnv' });
    expect(JSON.parse(reply.value!)).toEqual({ TOKEN: 'secret-in-env' });
  });
});
