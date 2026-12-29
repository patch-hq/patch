// What a card says about an agent's REST request: all of it, whatever its subject was written to know.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AGENT_FILES_PROTOCOL,
  ApprovalRequired,
  type SensitiveCard,
  type WireEvent,
} from '@patch/wire';
import { callerRig } from '../helpers/caller-rig.js';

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
      spawnErrorWaitMs: 10,
      validateClaudeToken: async () => ({ kind: 'valid', organizationId: 'org' }),
    });
    rig.hostLink.protocol = AGENT_FILES_PROTOCOL;
    rig.hostLink.realPath = (path) => path;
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
        } as WireEvent,
        'host-a',
      );
      await rig.hostLink.emit(
        {
          type: 'chat.state',
          hostId: 'host-a',
          chatId,
          permissionMode: 'default',
        } as WireEvent,
        'host-a',
      );
    }
    await rig.chatState.settled();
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

  it('naming the Manager as the chat to continue is asked for as moving it', async () => {
    const { says } = await cardOf('POST', '/api/chats', {
      ...START,
      continuedFrom: 'thread_manager',
    });
    expect(says).toContain('Move it to this computer and folder, and send it this prompt');
    expect(says).not.toContain('Carry it on in the new chat');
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

  it('a chat like its own needs no card, and one that would start wider names the mode it would get', async () => {
    const choose = async (permissionModeDefault: string) =>
      rig.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: await rig.surface('web'),
        payload: { permissionModeDefault },
      });
    const own = { ...START, hostId: 'host-a' };
    const started = async (body: object) => {
      const before = rig.hostLink.sent.length;
      const res = await ask('POST', '/api/chats', body);
      expect(res.body).not.toMatchObject({ error: 'approval_required' });
      return rig.hostLink.sent.slice(before).map((s) => s.event);
    };
    const startedIn = (permissionMode: string) =>
      expect.objectContaining({ type: 'chat.spawn_request', permissionMode });

    await choose('auto');
    const wider = await cardOf('POST', '/api/chats', own);
    expect(wider.lines).toContain('Mode: auto');
    expect(wider.lines).toContain('This chat: default');
    // The provider cannot run the account's choice, so the chat would start in Ask first: its own mode's
    // name, but there it runs commands in the folder unasked.
    const codex = await cardOf('POST', '/api/chats', { ...own, model: 'openai/gpt-5' });
    expect(codex.lines).toContain('This chat: default');
    expect(codex.lines).toContain('Mode: default');
    expect(codex.lines).toContain('On ChatGPT: Edits and runs commands in the project unasked');
    expect(await started({ ...own, permissionMode: 'plan' })).toContainEqual(startedIn('plan'));
    await choose('default');
    expect(await started(own)).toContainEqual(startedIn('default'));

    for (const elsewhere of [
      { hostId: 'host-b' },
      { folder: '/work/sub' },
      { continuedFrom: AGENT },
    ]) {
      expect((await cardOf('POST', '/api/chats', { ...own, ...elsewhere })).lines).toContain(
        'Mode: default',
      );
    }
    expect((await cardOf('POST', '/api/chats', { ...own, surprise: 1 })).says).toContain(
      'surprise',
    );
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
    // The same logs as a problem report's rows.
    const report = { hours: 2, salt: 'salt-salt' };
    const path = '/api/problem-report/log';
    const log = async (source: string) => (await cardOf('POST', path, { ...report, source })).lines;
    expect(await log('host:host-b')).toContain('Does: Reads its log over the last 2 hours');
    expect(await log('device:srf-phone')).toEqual([
      'Does: Reads the log of the device srf-phone over the last 2 hours',
    ]);
    // Past the check, and refused by the route itself.
    const own = { ...report, hours: 3, source: 'host:host-a' };
    expect((await ask('POST', path, own)).body).toMatchObject({ error: 'invalid body' });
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
