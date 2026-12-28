// What a card says about an agent's REST request: all of it, whatever its subject was written to know.

import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApprovalRequired,
  SENSITIVE_ACTIONS_PROTOCOL,
  type ChatSummary,
  type SensitiveCard,
  type WireEvent,
} from '@patch/wire';
import { agentCaller } from '../../src/caller/caller.js';
import { agentJudge } from '../../src/permissions/agent-requests.js';
import type { Lookups } from '../../src/permissions/stance.js';
import { createJob } from '../../src/permissions/subjects/jobs.js';
import { callerRig } from '../helpers/caller-rig.js';
import { permissionsRig } from '../helpers/permissions-rig.js';

const AGENT = 'chat-a';
const OTHER = 'chat-b';
const START = { hostId: 'host-b', folder: '/work', prompt: 'go' };

const linesOf = (card: SensitiveCard) => card.details.map((d) => `${d.label}: ${d.value}`);

describe('a card shows everything the request does', () => {
  let rig: Awaited<ReturnType<typeof callerRig>>;
  let hostKey: { authorization: string };
  beforeAll(async () => {
    rig = await callerRig({
      hostAnswerWaitMs: 10,
      validateClaudeToken: async () => ({ kind: 'valid', organizationId: 'org' }),
    });
    rig.hostLink.protocol = SENSITIVE_ACTIONS_PROTOCOL;
    hostKey = await rig.host('host-a');
    await rig.host('host-b');
    for (const id of ['host-a', 'host-b']) rig.hostLink.addOnlineHost(id);
    for (const chatId of [AGENT, OTHER]) {
      await rig.hostLink.emit(
        {
          type: 'chat.spawned',
          hostId: 'host-a',
          chatId,
          folder: '/work',
          permissionMode: 'default',
        } as WireEvent,
        'host-a',
      );
    }
  });
  afterAll(() => rig.close());

  const ask = (method: string, path: string, body?: unknown) =>
    rig.bridge('host-a', method, path, body, AGENT);
  const cardOf = async (method: string, path: string, body?: unknown) => {
    const { approvalId, card } = ApprovalRequired.parse((await ask(method, path, body)).body);
    // Ten may wait in one chat.
    await rig.app.inject({
      method: 'POST',
      url: '/api/permissions/cancel',
      headers: hostKey,
      payload: { approvalId },
    });
    return { canAlways: card.canAlways, lines: linesOf(card), says: linesOf(card).join('\n') };
  };

  it('a chat started on a model and account of its own says so, and may be always allowed', async () => {
    expect((await cardOf('POST', '/api/chats', START)).canAlways).toBe(true);
    const added = await rig.app.inject({
      method: 'POST',
      url: '/api/accounts/claude-code',
      headers: await rig.surface('web'),
      payload: { token: 'tok-a', label: 'Work' },
    });
    const { id } = added.json<{ secrets: { claude: { id: string }[] } }>().secrets.claude[0]!;
    const { lines, says, canAlways } = await cardOf('POST', '/api/chats', {
      ...START,
      localId: 'l1',
      model: 'claude-opus-5-5',
      preferredAccountId: id,
    });
    expect(lines).toContain('Model: Opus 5.5');
    expect(lines).toContain('Account: Work');
    expect(says).not.toContain('localId');
    expect(canAlways).toBe(true);
  });

  it('a hidden chat, and one with a wider mode than its own, are asked for as that', async () => {
    const says = async (body: object) =>
      (await cardOf('POST', '/api/chats', { ...START, ...body })).says;
    expect(await says({ hidden: true })).toContain('Start a chat that is hidden');
    const wider = 'Start work with more freedom than this chat has';
    expect(await says({ permissionMode: 'bypassPermissions' })).toContain(wider);
    expect(await says({ permissionMode: 'default' })).not.toContain(wider);
    expect(await says({ permissionMode: 'plan' })).not.toContain(wider);
  });

  it("a chat started as another's child is a change to that chat, and its own child is not", async () => {
    const other = await cardOf('POST', '/api/chats', { ...START, parentChatId: OTHER });
    expect(other.says).toContain('Start the new chat as one of its own');
    const own = await cardOf('POST', '/api/chats', { ...START, parentChatId: AGENT });
    expect(own.says).not.toContain(AGENT);
  });

  it('emptying a file, a new file and a new folder each say what they are', async () => {
    const files = '/api/hosts/host-b/files';
    const path = '/work/notes.md';
    const contentOf = async (...request: Parameters<typeof cardOf>) =>
      (await cardOf(...request)).lines.filter((l) => /^(Content|Sends)/.test(l));
    const write = { path, content: '', baseVersion: 'v1' };
    expect(await contentOf('PUT', `${files}/content`, write)).toEqual([
      'Content: (empty: everything in the file is removed)',
    ]);
    expect(await contentOf('PUT', `${files}/content`, { ...write, content: 'x' })).toEqual([
      'Content: x',
    ]);
    expect(await contentOf('POST', `${files}/create`, { path })).toEqual([
      'Content: (a new, empty file)',
    ]);
    expect(await contentOf('POST', `${files}/mkdir`, { path })).toEqual([
      'Content: (a new folder)',
    ]);
  });

  it('emptying a setting or a name says so', async () => {
    const settings = await cardOf('PATCH', '/api/settings', { claudeSettingsJson: '' });
    expect(settings.lines).toEqual(['claudeSettingsJson: (empty)']);
    const name = await cardOf('POST', `/api/chats/${OTHER}/rename`, { name: '' });
    expect(name.lines).toContain('To: name: (empty)');
  });

  it("asks for another computer's log and a device's, and not for its own computer's", async () => {
    expect((await cardOf('GET', '/api/hosts/host-b/log')).lines).toContain('Does: Reads its log');
    const device = await cardOf('POST', '/api/devices/log-pull', { device: 'Phone', sinceMs: 0 });
    expect(device.lines).toEqual([
      'Does: Reads the log of the device Phone since 1970-01-01T00:00:00.000Z',
    ]);
    // Past the check, and refused by the route itself.
    expect((await ask('GET', '/api/hosts/host-a/log?lines=0')).body).toMatchObject({
      error: 'invalid_input',
    });
  });

  it('reading a job is asked for as that, by name', async () => {
    const lines = async (what = '') => (await cardOf('GET', `/api/jobs/j-1${what}`)).lines;
    expect(await lines()).toEqual(['Job: j-1', 'Reads: What it does and when']);
    expect(await lines('/runs')).toEqual(['Job: j-1', 'Reads: Its past runs']);
    expect(await lines('/queue')).toEqual(['Job: j-1', 'Reads: The runs waiting']);
  });

  it('follows and stops a sign-in it was allowed to start without asking again', async () => {
    for (const [method, path, status] of [
      ['GET', '/api/accounts/claude-code/signin/s1', 410],
      ['DELETE', '/api/accounts/claude-code/signin/s1', 204],
      ['GET', '/api/accounts/codex/signin/s1', 410],
      ['DELETE', '/api/accounts/codex/signin/s1', 200],
      ['GET', '/api/mcp-oauth/status/s1', 410],
      ['POST', '/api/auth/daemon/join/status', 404],
    ] as const) {
      const res = await ask(method, path, method === 'POST' ? { code: 'c1' } : undefined);
      expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
    }
  });
});

it('a job that runs a command is asked for as that when only the server knows outside content is behind it', async () => {
  const { permissions, restrictedTurns } = permissionsRig(
    (chatId) => ({ chatId, hostId: 'h1', name: 'Mine', status: 'active' }) as ChatSummary,
  );
  const judge = agentJudge(permissions, {
    chat: async () => undefined,
  } as Partial<Lookups> as Lookups);
  const cardFor = async (): Promise<string> => {
    const req = {
      method: 'POST',
      url: '/api/jobs',
      routeOptions: { url: '/api/jobs' },
      params: {},
      query: {},
      body: { name: 'j', action: { type: 'script', command: 'curl x' } },
    } as unknown as FastifyRequest;
    const agent = agentCaller('acc', { hostId: 'h1', chatId: 'me' });
    const verdict = await judge(req, agent, { scopes: ['account'], agent: createJob });
    return JSON.stringify(verdict);
  };
  const title = 'Create a job that runs a command, from work that outside content started';
  expect(await cardFor()).not.toContain(title);
  restrictedTurns.delivered({
    type: 'patch.send_to',
    requestId: 'r',
    sourceChatId: 'x',
    targetChatId: 'me',
    message: 'm',
    restricted: true,
  } as WireEvent);
  expect(await cardFor()).toContain(title);
});
