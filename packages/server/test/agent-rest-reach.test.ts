// The server holds an agent to the account's sensitive actions setting on its REST routes itself
// (spec/03 § Cross-chat tools), so a host that relays an agent's request without checking opens nothing.

import { accessAll } from './helpers/access-body.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ACCESS_PROTOCOL,
  AGENT_FILES_PROTOCOL,
  PROMPT_CATALOGUE,
  type WireEvent,
} from '@patch/wire';
import { ApprovalRequired } from '@patch/wire/access';
import { callerRig } from './helpers/caller-rig.js';

type Rig = Awaited<ReturnType<typeof callerRig>>;

const HOST = 'host-a';
const OTHER = 'host-b';
const AGENT = 'agent-a';

const ACROSS_ACCOUNT: Array<[method: string, path: string, body?: object]> = [
  ...[HOST, OTHER].flatMap((h): Array<[string, string, object?]> => {
    const files = `/api/hosts/${h}/files`;
    return [
      ['GET', `${files}?path=/tmp`],
      ['GET', `${files}/content?path=/tmp/a`],
      ['GET', `${files}/head?path=/tmp/a`],
      ['GET', `${files}/status?path=/tmp/a`],
      ['GET', `${files}/raw?path=/tmp/a.png`],
      ['GET', `${files}/places`],
      ['GET', `${files}/recent`],
      ['PUT', `${files}/content`, { path: '/tmp/a', content: 'x', baseVersion: 'v' }],
      ['POST', `${files}/create`, { path: '/tmp/a' }],
      ['POST', `${files}/mkdir`, { path: '/tmp/d' }],
      ['POST', `${files}/delete`, { path: '/tmp/a' }],
      ['POST', `${files}/rename`, { path: '/tmp/a', to: '/tmp/b' }],
      ['GET', `/api/folders/browse?hostId=${h}`],
      ['POST', `/api/folders/create?hostId=${h}&dir=/tmp/new`],
      ['POST', `/api/browser-use/${h}/stop`],
      ['POST', `/api/hosts/${h}/session-history/clear`, { scope: 'archived' }],
    ];
  }),
  ['GET', '/api/browser-use'],
  ['GET', '/api/memories'],
  ['GET', '/api/memories/m1'],
];

describe('an agent’s REST calls, held to the account setting by the server', () => {
  let rig: Rig;
  let person: { authorization: string };
  let hostKey: { authorization: string };

  beforeAll(async () => {
    rig = await callerRig({ hostAnswerWaitMs: 10, spawnErrorWaitMs: 10 });
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
    rig.hostLink.realPath = (path) => path;
    for (const host of [HOST, OTHER]) {
      await rig.host(host);
      rig.hostLink.addOnlineHost(host);
    }
    person = await rig.surface('web');
    hostKey = await rig.host(HOST);
    const chats: Array<[chatId: string, hostId: string, parentChatId?: string]> = [
      [AGENT, HOST],
      ['child', OTHER, AGENT],
      ['stranger', HOST],
      ['elsewhere', OTHER],
    ];
    for (const [chatId, hostId, parentChatId] of chats) {
      await rig.hostLink.emit(
        {
          type: 'chat.spawned',
          hostId,
          chatId,
          folder: '/tmp/chat',
          ...(parentChatId === undefined ? {} : { parentChatId }),
        } as WireEvent,
        hostId,
      );
    }
    await rig.chatState.settled();
    await rig.store.records.append(
      chats.map(
        ([chatId], i) =>
          ({
            type: 'chat.message',
            chatId,
            seq: 0,
            role: 'user',
            content: `said in ${chatId}`,
            createdAt: 2000 + i,
          }) as WireEvent,
      ),
    );
  });
  afterAll(() => rig.close());

  const setMode = async (sensitiveActions: 'ask' | 'off' | 'always') => {
    const res = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: person,
      payload: accessAll(sensitiveActions),
    });
    expect(res.statusCode).toBe(200);
  };

  const cancel = async (body: unknown) => {
    const { approvalId } = ApprovalRequired.parse(body);
    await rig.app.inject({
      method: 'POST',
      url: '/api/permissions/cancel',
      headers: hostKey,
      payload: { approvalId },
    });
  };
  const filesAskedSince = (before: number) =>
    rig.hostLink.sent
      .slice(before)
      .flatMap((s) =>
        s.event.type === 'patch.host_files.request' ? [s.event.forAgent ?? s.event.op] : [],
      );

  const listed = async (from: string, asking?: string) => {
    const res = await rig.bridge(from, 'GET', '/api/chats', undefined, asking);
    expect(res.status).toBe(200);
    return (res.body as { chats: { chatId: string }[] }).chats.map((c) => c.chatId).sort();
  };
  const activity = async (from: string, asking?: string) => {
    const path = '/api/activity?since=1000&until=9000';
    const res = await rig.bridge(from, 'GET', path, undefined, asking);
    expect(res.status).toBe(200);
    return (res.body as { messages: { chatId: string }[] }).messages.map((m) => m.chatId).sort();
  };
  const EVERY = [AGENT, 'child', 'elsewhere', 'stranger'];

  it('off: files, folders, browser use and memories are refused, and no host is asked', async () => {
    await setMode('off');
    const before = rig.hostLink.sent.length;
    for (const [method, path, body] of ACROSS_ACCOUNT) {
      const res = await rig.bridge(HOST, method, path, body, AGENT);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: 'sensitive_off' });
    }
    const asked = rig.hostLink.sent.slice(before).map((s) => s.event.type);
    expect(asked.filter((type) => type !== 'patch.api.response')).toEqual([]);
  });

  it('a list of every chat, job or message is asked about or refused, and never cut short', async () => {
    const lists = ['/api/chats', '/api/activity?since=1000&until=9000', '/api/jobs'];
    for (const path of lists) {
      await setMode('off');
      expect((await rig.bridge(HOST, 'GET', path, undefined, AGENT)).body, path).toMatchObject({
        error: 'sensitive_off',
      });
      await setMode('ask');
      const first = await rig.bridge(HOST, 'GET', path, undefined, AGENT);
      expect(first.body, path).toMatchObject({
        error: 'approval_required',
        levels: [{ level: 'chat' }, { level: 'all-agents' }],
      });
      const more = path.includes('?') ? `${path}&messagesCursor=1500` : `${path}?limit=1`;
      const next = await rig.bridge(HOST, 'GET', more, undefined, AGENT);
      expect((next.body as { approvalId: string }).approvalId, more).toBe(
        (first.body as { approvalId: string }).approvalId,
      );
    }
    // A host too old to ask is shown the lineage, as it always was.
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL - 1;
    expect(await listed(HOST, AGENT)).toEqual([AGENT, 'child']);
    expect(await activity(HOST, AGENT)).toEqual([AGENT, 'child']);
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
    // The agent is on host-a: host-b naming it is shown nothing.
    for (const path of ['/api/chats', '/api/activity']) {
      const res = await rig.bridge(OTHER, 'GET', path, undefined, AGENT);
      expect(res.body, path).toMatchObject({ error: 'never_for_agents' });
    }
  });

  it('off: artifacts are listed for a chat the agent reaches and no other', async () => {
    await setMode('off');
    const list = (chatId: string) =>
      rig.bridge(HOST, 'GET', `/api/chats/${chatId}/artifacts`, undefined, AGENT);
    expect((await list('child')).status).toBe(200);
    expect((await list('stranger')).status).toBe(403);
    expect((await list('elsewhere')).status).toBe(403);
  });

  it('jobs are asked about whatever the switch said, by the job and what is done to it', async () => {
    await setMode('ask');
    for (const [method, path] of [
      ['POST', '/api/jobs'],
      ['PATCH', '/api/jobs/j1'],
      ['POST', '/api/jobs/j1/enable'],
      ['POST', '/api/jobs/j1/run'],
    ] as const) {
      const res = await rig.bridge(HOST, method, path, {}, AGENT);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: 'approval_required' });
    }
  });

  it('the host itself, and an agent where the setting is always, are shown the whole account', async () => {
    await setMode('off');
    expect(await listed(HOST)).toEqual(EVERY);
    expect(await activity(HOST)).toEqual(EVERY);
    expect((await rig.bridge(HOST, 'GET', '/api/memories')).status).toBe(200);
    await setMode('always');
    expect(await listed(HOST, AGENT)).toEqual(EVERY);
    expect(await activity(HOST, AGENT)).toEqual(EVERY);
    expect((await rig.bridge(HOST, 'GET', '/api/memories', undefined, AGENT)).status).toBe(200);
  });

  it('a chat and a job it starts over REST keep the tools off that a person switched off in its own', async () => {
    await setMode('always');
    await rig.hostLink.emit(
      { type: 'chat.state', hostId: HOST, chatId: AGENT, disabledTools: ['Bash'] } as WireEvent,
      HOST,
    );
    await rig.chatState.settled();
    const before = rig.hostLink.sent.length;
    const start = { hostId: OTHER, folder: '/tmp/chat', prompt: 'go' };
    await rig.bridge(HOST, 'POST', '/api/chats', start, AGENT);
    expect(rig.hostLink.sent.slice(before).map((s) => s.event)).toContainEqual(
      expect.objectContaining({ type: 'chat.spawn_request', disabledTools: ['Bash'] }),
    );

    const job = {
      name: 'nightly',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'spawn', ...start },
    };
    const made = await rig.bridge(HOST, 'POST', '/api/jobs', job, AGENT);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id } = made.body as { id: string };
    expect(rig.jobs.get(id)?.disabledTools).toEqual(['Bash']);

    const byPerson = await rig.app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: person,
      payload: job,
    });
    const theirs = (byPerson.json() as { id: string }).id;
    // An id already used is answered with its job, so a create that names one asks to read it too.
    await setMode('ask');
    const named = await rig.bridge(HOST, 'POST', '/api/jobs', { ...job, id: theirs }, AGENT);
    expect(JSON.stringify(ApprovalRequired.parse(named.body).card)).toContain(theirs);
    await cancel(named.body);
    await setMode('always');
    expect(rig.jobs.get(theirs)?.disabledTools).toBeUndefined();
    const edit = await rig.bridge(HOST, 'PATCH', `/api/jobs/${theirs}`, { name: 'mine' }, AGENT);
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(rig.jobs.get(theirs)?.disabledTools).toEqual(['Bash']);
  });

  it('a turn outside content started tells no chat anything here unasked, where nothing marks it as that', async () => {
    const restricted = { restricted: true } as const;
    const cron = { type: 'cron', expression: '0 9 * * *' };
    const action = { type: 'spawn', hostId: HOST, folder: '/tmp/chat', prompt: 'go' };
    const made = await rig.app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: person,
      payload: { name: 'theirs', trigger: cron, action },
    });
    const job = (made.json() as { id: string }).id;
    for (const mode of ['ask', 'always'] as const) {
      await setMode(mode);
      for (const [method, path, body] of [
        ['POST', '/api/chats', { hostId: HOST, folder: '/tmp/chat', prompt: 'go' }],
        ['POST', '/api/chats/child/send-to', { message: 'go' }],
        ['POST', '/api/threads/manager/send-to', { message: 'go' }],
        ['POST', '/api/chats/stranger/goal', { goal: 'go' }],
        ['POST', '/api/chats/stranger/todos', { todos: ['go'] }],
        ['POST', '/api/chats/stranger/reminder', { text: 'go' }],
        ['POST', '/api/chats/stranger/loop', { every: '10m', message: 'go' }],
        ['POST', '/api/chats/stranger/continue', {}],
        ['POST', '/api/jobs', { name: 'n', trigger: cron, action }],
        ['PATCH', `/api/jobs/${job}`, { autonomyPrompt: 'go' }],
        ['POST', `/api/jobs/${job}/run`, { draft: { autonomyPrompt: 'go' } }],
        ['POST', '/api/hooks', { name: 'n' }],
        ['PUT', '/api/memories/m1', { body: 'go' }],
        ['PATCH', '/api/settings', { claudeSettingsJson: '{}' }],
      ] as const) {
        const res = await rig.bridge(HOST, method, path, body, AGENT, restricted);
        expect(res.body, `${mode} ${method} ${path}`).toMatchObject({ error: 'approval_required' });
        await cancel(res.body);
      }
    }
    // What says nothing to a chat is asked about, whatever the setting, whoever the chat is to it.
    for (const chat of ['stranger', 'child', AGENT]) {
      for (const [method, action, body] of [
        ['POST', '/stop', {}],
        ['POST', '/archive', {}],
        ['POST', '/hide', {}],
        ['POST', '/model', { model: 'claude-haiku-5-5' }],
        ['POST', '/untrust-folder', {}],
        ['DELETE', '', undefined],
      ] as const) {
        const path = `/api/chats/${chat}${action}`;
        const res = await rig.bridge(HOST, method, path, body, AGENT, restricted);
        expect(res.body, `${method} ${path}`).toMatchObject({ error: 'approval_required' });
        await cancel(res.body);
      }
    }
    const read = await rig.bridge(HOST, 'GET', '/api/chats/child', undefined, AGENT, restricted);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
  });

  it('a file is asked about by its real path, and that is the only path the computer is then told', async () => {
    await setMode('ask');
    rig.hostLink.realPath = (path) => path.replace('/repo/notes', '/home/someone/private');
    const files = `/api/hosts/${OTHER}/files`;
    const folder = `hostId=${OTHER}&dir=/repo/notes`;
    const wanted = '/home/someone/private';
    for (const [method, path, body] of [
      ['GET', `${files}/content?path=/repo/notes`],
      ['PUT', `${files}/content`, { path: '/repo/notes', content: 'x', baseVersion: 'v' }],
      ['POST', `${files}/delete`, { path: '/repo/notes' }],
      ['POST', `${files}/rename`, { path: '/a', to: '/repo/notes' }],
      ['GET', `/api/folders/browse?${folder}`],
      ['POST', `/api/folders/create?${folder}`],
    ] as Array<[string, string, object?]>) {
      const first = await rig.bridge(HOST, method, path, body, AGENT);
      const { card } = ApprovalRequired.parse(first.body);
      await cancel(first.body);
      const shown = card.details.map((d) => d.value).join('\n');
      expect(shown, `${method} ${path}`).toContain(wanted);
      expect(shown, `${method} ${path}`).not.toContain('/repo/notes');
      const before = rig.hostLink.sent.length;
      await setMode('always');
      const run = rig.bridge(HOST, method, path, body, AGENT);
      const told = await vi.waitFor(() => {
        const event = rig.hostLink.sent
          .slice(before)
          .map((s) => s.event)
          .find((e) => 'requestId' in e && !('forAgent' in e && e.forAgent === 'resolve'));
        expect(event).toBeDefined();
        return event!;
      });
      expect(told).toMatchObject({ type: 'patch.host_files.request', forAgent: 'run' });
      expect(JSON.stringify(told)).toContain(wanted);
      expect(JSON.stringify(told)).not.toContain('/repo/notes');
      const { requestId } = told as { requestId: string };
      const type = 'patch.host_files.response';
      await rig.hostLink.emit(
        { type, requestId, hostId: OTHER, ok: true, path: wanted, entries: [] },
        OTHER,
      );
      expect((await run).status, `${method} ${path}`).toBe(200);
      await setMode('ask');
    }
    rig.hostLink.realPath = (path) => path;
  });

  it('a computer’s key files are refused in every mode, and one too old to tell is given no agent’s request', async () => {
    const path = `/api/hosts/${OTHER}/files/content?path=/repo/notes`;
    for (const mode of ['ask', 'always'] as const) {
      await setMode(mode);
      rig.hostLink.realPath = () => ({ code: 'permission_denied' });
      let before = rig.hostLink.sent.length;
      const keys = await rig.bridge(HOST, 'GET', path, undefined, AGENT);
      expect(keys).toMatchObject({ status: 403, body: { error: 'permission_denied' } });
      expect(filesAskedSince(before)).toEqual(['resolve']);
      rig.hostLink.realPath = (at) => at;

      rig.hostLink.protocol = AGENT_FILES_PROTOCOL - 1;
      before = rig.hostLink.sent.length;
      const old = await rig.bridge(HOST, 'GET', path, undefined, AGENT);
      rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
      expect(old).toMatchObject({
        status: 403,
        body: {
          error: 'file_host_too_old',
          message: PROMPT_CATALOGUE.get('denial.sensitive-file-host-too-old').default,
        },
      });
      expect(filesAskedSince(before)).toEqual([]);
    }
  });

  it('a person’s own file browser follows a link and is asked nothing', async () => {
    const before = rig.hostLink.sent.length;
    void rig.app.inject({
      method: 'GET',
      url: `/api/hosts/${OTHER}/files/content?path=/repo/notes`,
      headers: person,
    });
    await vi.waitFor(() => expect(filesAskedSince(before)).toEqual(['read']));
    const { event } = rig.hostLink.sent.at(-1)!;
    expect(event).toMatchObject({ path: '/repo/notes' });
    expect(event).not.toHaveProperty('forAgent');
  });

  it('a subagent is held to the setting for messages, calls and what the chat that started it works through', async () => {
    await rig.hostLink.emit(
      {
        type: 'chat.spawned',
        hostId: HOST,
        chatId: 'helper',
        folder: '/tmp/chat',
        subagentOf: AGENT,
      } as WireEvent,
      HOST,
    );
    for (const [mode, error] of [
      ['off', 'sensitive_off'],
      ['ask', 'approval_required'],
    ] as const) {
      await setMode(mode);
      for (const [path, body] of [
        ['/api/chats/stranger/send-to', { message: 'go' }],
        [`/api/chats/${AGENT}/send-to`, { message: 'go' }],
        ['/api/threads/manager/send-to', { message: 'go' }],
        [`/api/chats/${AGENT}/attachment`, {}],
        [`/api/chats/${AGENT}/attachments/detach`, { ids: ['f1'] }],
        [`/api/chats/${AGENT}/goal`, { goals: null }],
        [`/api/chats/${AGENT}/todos`, { todos: [] }],
        [`/api/chats/${AGENT}/reminder`, { reminder: 'go' }],
        [`/api/chats/${AGENT}/loop`, { loop: { message: 'go', every: '10m' } }],
      ] as const) {
        const res = await rig.bridge(HOST, 'POST', path, body, 'helper');
        expect(res.body, `${mode} ${path}`).toMatchObject({ error });
        if (mode === 'ask') await cancel(res.body);
      }
      const file = `/api/chats/${AGENT}/attachment/f1`;
      const taken = await rig.bridge(HOST, 'DELETE', file, undefined, 'helper');
      expect(taken.body, mode).toMatchObject({ error });
      if (mode === 'ask') await cancel(taken.body);
    }
  });

  it('what an agent sends the Manager or a chat is marked as its own chat’s words', async () => {
    await setMode('always');
    const before = rig.hostLink.sent.length;
    for (const path of ['/api/threads/manager/send-to', '/api/chats/stranger/send-to']) {
      expect((await rig.bridge(HOST, 'POST', path, { message: 'go' }, AGENT)).status).toBe(200);
    }
    const from = rig.hostLink.sent
      .slice(before)
      .flatMap(({ event }) => (event.type === 'chat.input' ? [event] : []));
    expect(from).toMatchObject(
      Array(2).fill({ origin: 'machine', source: { kind: 'chat', chatId: AGENT } }),
    );
  });

  it('a chat an agent starts carries who started it, and one a person starts does not', async () => {
    await setMode('always');
    const before = rig.hostLink.sent.length;
    const body = { hostId: HOST, folder: '/tmp/chat', prompt: 'go' };
    await rig.bridge(HOST, 'POST', '/api/chats', body, AGENT);
    await rig.app.inject({ method: 'POST', url: '/api/chats', headers: person, payload: body });
    const starts = rig.hostLink.sent
      .slice(before)
      .flatMap(({ event }) => (event.type === 'chat.spawn_request' ? [event.source] : []));
    expect(starts).toEqual([{ kind: 'chat', chatId: AGENT, title: null }, undefined]);
  });

  it('a goal, tasks or loop goes to the host with whether an agent set it', async () => {
    await setMode('ask');
    const changes = [
      ['goal', { goals: null }],
      ['todos', { todos: [] }],
      ['loop', { loop: { message: 'go', every: '10m' } }],
    ] as const;
    const before = rig.hostLink.sent.length;
    for (const [what, body] of changes) {
      const url = `/api/chats/${AGENT}/${what}`;
      expect((await rig.bridge(HOST, 'POST', url, body, AGENT)).status, what).toBe(200);
      await rig.app.inject({ method: 'POST', url, headers: person, payload: body });
    }
    const origins = rig.hostLink.sent
      .slice(before)
      .flatMap(({ event }) =>
        event.type === 'chat.goal_request' ||
        event.type === 'chat.todos_request' ||
        event.type === 'chat.loop_request'
          ? [event.origin]
          : [],
      );
    expect(origins).toEqual(changes.flatMap(() => ['machine', undefined]));
  });

  it('a bug report is asked about and says what it is, and what only a person does is never an agent’s', async () => {
    const waiting = await rig.app.inject({
      method: 'POST',
      url: '/api/auth/signin/request',
      payload: { clientType: 'surface-web', deviceId: 'device-n', label: 'Chrome on Ubuntu' },
    });
    const { id } = waiting.json() as { id: string };
    const report = { title: 'Send is dead', description: 'Tapping it does nothing', route: 'chat' };
    await setMode('ask');
    const res = await rig.bridge(HOST, 'POST', '/api/issue-reports', report, AGENT);
    const { card } = ApprovalRequired.parse(res.body);
    const shown = card.details.map((d) => d.value).join('\n');
    for (const words of Object.values(report)) expect(shown).toContain(words);
    await cancel(res.body);
    for (const mode of ['ask', 'always', 'off'] as const) {
      await setMode(mode);
      for (const [method, path, body] of [
        ['GET', '/api/auth/signin/pending', undefined],
        ['POST', `/api/auth/signin/${id}/deny`, {}],
        ['PUT', '/api/issue-reporting', { enabled: true }],
      ] as const) {
        const never = await rig.bridge(HOST, method, path, body, AGENT);
        expect(never.body, `${mode} ${path}`).toMatchObject({ error: 'never_for_agents' });
      }
    }
    await setMode('off');
    const off = await rig.bridge(HOST, 'POST', '/api/issue-reports', report, AGENT);
    expect(off.body).toMatchObject({ error: 'sensitive_off' });
  });

  it('an agent connects and lists an app as Agent access says, and cannot remove one', async () => {
    const connect = (more = {}) =>
      rig.bridge(HOST, 'POST', '/api/apps', { name: 'To do' }, AGENT, more);
    await setMode('off');
    expect((await connect()).body).toMatchObject({ error: 'sensitive_off' });
    await setMode('ask');
    const asked = await connect();
    const { card } = ApprovalRequired.parse(asked.body);
    expect(card.title).toBe('Connect an app');
    expect(card.details.map((d) => d.value).join('\n')).toContain('To do');
    await cancel(asked.body);
    await setMode('always');
    expect((await connect({ restricted: true })).status).toBe(403);

    const made = await connect();
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const { app, key } = made.body as { app: { id: string }; key: string };
    expect(key).toMatch(/^patchapp_/);
    const listed = await rig.bridge(HOST, 'GET', '/api/apps', undefined, AGENT);
    expect(listed.body).toMatchObject({ apps: [{ name: 'To do' }] });
    expect(JSON.stringify(listed.body)).not.toContain(key);
    // Taking one away is the person's.
    const refused = await rig.bridge(HOST, 'DELETE', `/api/apps/${app.id}`, undefined, AGENT);
    expect(refused.body).toMatchObject({ error: 'never_for_agents' });
    const gone = await rig.app.inject({
      method: 'DELETE',
      url: `/api/apps/${app.id}`,
      headers: person,
    });
    expect(gone.statusCode).toBe(200);
  });

  it('an app that may send messages as the person says so on its card', async () => {
    await setMode('ask');
    const body = { name: 'To do', sendsAsUser: true };
    const res = await rig.bridge(HOST, 'POST', '/api/apps', body, AGENT);
    const { card } = ApprovalRequired.parse(res.body);
    expect(card.details.map((d) => d.value)).toContain('Send messages as you');
    await cancel(res.body);
  });

  it('a voice note, which is the person speaking, is never an agent’s', async () => {
    for (const mode of ['ask', 'always'] as const) {
      await setMode(mode);
      const res = await rig.bridge(HOST, 'POST', '/api/voice/note', {}, AGENT);
      expect(res.body, mode).toMatchObject({ error: 'never_for_agents' });
    }
  });

  it('a turn outside content started asks for the reads any other makes unasked', async () => {
    const log = `/api/hosts/${HOST}/log`;
    for (const mode of ['ask', 'always'] as const) {
      await setMode(mode);
      for (const path of ['/api/hosts', '/api/settings/shared', '/api/artifact-templates', log]) {
        const outside = await rig.bridge(HOST, 'GET', path, undefined, AGENT, { restricted: true });
        expect(outside.body, `${mode} ${path}`).toMatchObject({ error: 'approval_required' });
        await cancel(outside.body);
        if (path === log) continue;
        const ordinary = await rig.bridge(HOST, 'GET', path, undefined, AGENT);
        expect(ordinary.status, `${mode} ${path}`).toBe(200);
      }
    }
  });

  it('what the person marks or presses Send on is never an agent’s, in its own chat or its parent', async () => {
    const said = [
      ['/api/chats/agent-a/artifact/a1/action', { id: 'x', text: 'Approved' }],
      ['/api/pads/p1/send', {}],
      ['/api/views/v1/marks', { itemId: 'i', verdict: 'yes' }],
      ['/api/views/v1/send', {}],
    ] as const;
    for (const mode of ['ask', 'always'] as const) {
      await setMode(mode);
      for (const [path, body] of said) {
        for (const asking of [AGENT, 'helper']) {
          const res = await rig.bridge(HOST, 'POST', path, body, asking);
          expect(res.body, `${mode} ${path}`).toMatchObject({ error: 'never_for_agents' });
        }
      }
    }
    // A screen shows pages and their Send too.
    for (const kind of ['web', 'screen'] as const) {
      const [url, payload] = said[0];
      const headers = await rig.surface(kind);
      const res = await rig.app.inject({ method: 'POST', url, headers, payload });
      expect(res.json(), kind).toEqual({ error: 'artifact not found' });
    }
  });

  describe('a saved template', () => {
    const at = '/api/artifact-templates';
    const PAGE = '<p>new page</p>';
    const template = (chatId: string, templateId?: string, more: object = {}) => ({
      chatId,
      name: 'Report',
      html: PAGE,
      data: null,
      ...(templateId === undefined ? {} : { templateId }),
      ...more,
    });
    const save = (as: string, body: object, asking = {}) =>
      rig.bridge(as === 'child' ? OTHER : HOST, 'POST', at, body, as, asking);
    const saved = async (as = AGENT) => {
      const res = await save(as, template(as));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body as { templateId: string }).templateId;
    };
    const as = async (
      headers: { authorization: string },
      method: 'GET' | 'POST',
      url: string,
      payload?: object,
    ) => {
      const res = await rig.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() as Record<string, unknown> };
    };
    const now = async (id: string) => (await as(person, 'GET', `${at}/${id}`)).body;
    /** What the card says, taken away again. */
    const asked = async (res: { body?: unknown }) => {
      const { card } = ApprovalRequired.parse(res.body);
      await cancel(res.body);
      return {
        ...card,
        says: Object.fromEntries(card.details.map(({ label, value }) => [label, value])),
      };
    };

    beforeEach(() => setMode('ask'));

    it('is replaced unasked by the chat that saved it, and by any other only when asked', async () => {
      const id = await saved();
      expect((await save(AGENT, template(AGENT, id, { name: 'Mine' }))).status).toBe(200);
      expect(await now(id)).toMatchObject({ name: 'Mine' });
      // The child is in the lineage of the chat that saved it, and is still another chat.
      for (const other of ['stranger', 'child']) {
        const card = await asked(
          await save(other, template(other, id, { html: PAGE, data: { n: 1 } })),
        );
        expect(card).toMatchObject({ request: 'template.change', group: 'patch' });
        expect(card.says).toEqual({
          Template: `Mine (${id})`,
          'Saved by': AGENT,
          'Last saved': new Date((await now(id))['updatedAt'] as number).toISOString(),
          Change: 'Replace it',
          'New name': 'Report',
          'New page': PAGE,
          'New example data': '{\n  "n": 1\n}',
        });
      }
      expect(await now(id)).toMatchObject({ name: 'Mine', data: null });
    });

    it('shows as sent what the card has no row for, and nothing twice', async () => {
      const id = await saved();
      // `name` is read and left out, being what it already is; the others are not read at all.
      const card = await asked(
        await save(
          'stranger',
          template('stranger', id, { name: 'Report', admin: true, 'New name': 'Only you' }),
        ),
      );
      const sent = Object.entries(card.says).filter(([label]) => label.startsWith('Sent: '));
      expect(sent).toEqual([
        ['Sent: name', 'Report'],
        ['Sent: admin', 'true'],
        ['Sent: New name', 'Only you'],
      ]);
      expect(card.says).not.toHaveProperty('New name');
    });

    it('shows a name sent in the query and in the body as two', async () => {
      const id = await saved();
      const card = await asked(
        await rig.bridge(
          HOST,
          'POST',
          `${at}?mark=q`,
          template('stranger', id, { mark: 'b' }),
          'stranger',
        ),
      );
      expect(card.says).toMatchObject({ 'Sent: mark (query)': 'q', 'Sent: mark (body)': 'b' });
    });

    it('from a host below 36 runs what the setting allows and is refused what would need a person', async () => {
      const id = await saved();
      rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL - 1;
      try {
        await setMode('ask');
        expect((await save('stranger', template('stranger', id))).body).toMatchObject({
          error: 'host_too_old',
        });
        await setMode('always');
        expect((await save('stranger', template('stranger', id))).status).toBe(200);
      } finally {
        rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
      }
    });

    it('is asked about for a turn outside content started, a new one too', async () => {
      const id = await saved();
      const restricted = { restricted: true };
      for (const mode of ['ask', 'always'] as const) {
        await setMode(mode);
        const card = await asked(await save(AGENT, template(AGENT, id), restricted));
        expect(card).toMatchObject({ request: 'template.change' });
        await asked(await save(AGENT, template(AGENT), restricted));
      }
    });

    it('is held to the setting, and stays with the chat that saved it', async () => {
      const id = await saved();
      await setMode('off');
      expect((await save('stranger', template('stranger', id))).body).toMatchObject({
        error: 'sensitive_off',
      });
      expect((await save(AGENT, template(AGENT, id))).status).toBe(200);
      await setMode('always');
      expect((await save('stranger', template('stranger', id, { name: 'S' }))).status).toBe(200);
      expect(await now(id)).toMatchObject({ name: 'S', owner: AGENT, chatId: AGENT });
      await setMode('ask');
      expect((await save(AGENT, template(AGENT, id))).status).toBe(200);
      await asked(await save('stranger', template('stranger', id)));
    });

    it('is no card when its page or data is more than one shows, or the agent speaks for another chat', async () => {
      const id = await saved();
      const long = 'x'.repeat(20_001);
      for (const more of [{ html: long }, { data: { long } }]) {
        expect((await save('stranger', template('stranger', id, more))).body).toMatchObject({
          error: 'approval_too_long',
        });
      }
      expect((await save('stranger', template(AGENT, id))).body).toMatchObject({
        error: 'never_for_agents',
      });
    });

    it('that a person saved is asked about too, and only a person’s app replaces it itself', async () => {
      const mine = await saved();
      const made = await as(person, 'POST', at, template(AGENT));
      const theirs = made.body['templateId'] as string;
      const { says } = await asked(await save(AGENT, template(AGENT, theirs)));
      expect(says).toMatchObject({ Template: `Report (${theirs})`, 'New example data': 'None' });
      expect(says).not.toHaveProperty('Saved by');

      const terminal = await rig.surface('terminal');
      for (const id of [mine, theirs]) {
        expect(await as(terminal, 'POST', at, template(AGENT, id))).toMatchObject({
          status: 403,
          body: { error: 'not_your_template' },
        });
      }
      expect((await as(person, 'POST', at, template(AGENT, mine))).status).toBe(200);
    });

    it('is deleted only when asked, by a card that names it', async () => {
      const id = await saved();
      const remove = (as: string, which: string) =>
        rig.bridge(HOST, 'DELETE', `${at}/${which}`, undefined, as);
      for (const chat of ['stranger', AGENT]) {
        expect((await asked(await remove(chat, id))).says).toMatchObject({
          Template: `Report (${id})`,
          'Saved by': AGENT,
          Change: 'Delete it',
        });
      }
      expect((await now(id))['templateId']).toBe(id);
      expect((await remove('stranger', 'f'.repeat(32))).status).toBe(404);
    });
  });

  it("an agent's change to an address takes a job's full access from it, allowed or not", async () => {
    await setMode('always');
    const as = async (method: 'POST' | 'PUT' | 'GET', url: string, payload?: object) => {
      const res = await rig.app.inject({
        method,
        url,
        headers: person,
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
      return res.json() as { id: string; trigger: { address: string } };
    };
    const check = { type: 'token', from: { in: 'header', name: 'x' } };
    const { id, trigger } = await as('POST', '/api/jobs', {
      name: 'hook',
      trigger: { type: 'webhook', check, secret: 's' },
      action: { type: 'spawn', hostId: HOST, folder: '/tmp/chat', prompt: 'go' },
    });
    const address = `/api/addresses/${trigger.address}`;
    for (const [method, path, body] of [
      ['POST', `${address}/rotate-secret`, {}],
      ['PATCH', `/api/jobs/${id}`, { trigger: { type: 'webhook', check, secret: 'mine' } }],
      ['PATCH', address, { check: { type: 'none' } }],
    ] as const) {
      await as('PUT', `/api/jobs/${id}/outside-access`, { full: true });
      expect(rig.jobs.get(id)?.outsideAccess).toBe('granted');
      const res = await rig.bridge(HOST, method, path, body, AGENT);
      expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
      expect(rig.jobs.get(id)?.outsideAccess, `${method} ${path}`).toBeUndefined();
    }
  });
});
