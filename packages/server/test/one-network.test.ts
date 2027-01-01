// The hosts of one account are one network (spec/10 § Callers): whatever a host, or an agent on it,
// may do to a chat, job, folder, file or log on its own host, it may do on any host of the account,
// and is refused the same. Every action here runs against a thing on the asking host and the same
// thing on another, and the two answers must match.

import { accessBody } from './helpers/access-body.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { AGENT_ACCESS_PROTOCOL, HOST_CALLER_ID, type WireEvent } from '@patch/wire';
import { callerRig } from './helpers/caller-rig.js';

type Rig = Awaited<ReturnType<typeof callerRig>>;
type Answer = { status: number; body?: unknown };

const ASKING = 'host-a';
const OTHER = 'host-b';
/** The agent asking, on host-a, and the chats it started on each host. */
const AGENT = 'agent-a';

/** Each action, aimed at `host`: what `by` (an agent, or a person at a host) does there to a chat (`chat`) or to the host itself. */
type Action = (
  rig: Rig,
  ask: Asker,
  target: { host: string; chat: string; by: string },
) => Promise<Answer>;
type Asker = (method: string, path: string, body?: unknown) => Promise<Answer>;

const post =
  (action: string, body?: unknown): Action =>
  (_rig, ask, { chat }) =>
    ask('POST', `/api/chats/${chat}/${action}`, body);

/** Chat actions: an agent is held to what it reaches, a host and a person to nothing. */
const CHAT_ACTIONS: Record<string, Action> = {
  archive: post('archive', { archived: true }),
  hide: post('hide', { hidden: true }),
  pin: post('pin', { pinned: true }),
  rename: post('rename', { name: 'New' }),
  move: post('move', { hostId: 'host-c', folder: '/tmp/moved' }),
  'artifacts/archive': post('artifacts/archive', { artifactIds: ['a1'], archived: true }),
  'saved artifacts': (_rig, ask, { chat }) => ask('GET', `/api/chats/${chat}/artifacts?saved=true`),
  'resume-now': post('resume-now'),
  'continue-turn': post('continue-turn'),
  model: post('model', { model: 'claude-x' }),
};

/** What an allowed action answers when it is not a plain success, and why. */
const ANSWERED_OTHERWISE: Record<string, number> = {
  // Nobody plays the host here, so its answer to a model change never comes.
  model: 504,
  // The chat has published no artifact.
  'artifacts/archive': 404,
};

const expectAllowed = (answer: Answer, name: string) => {
  const otherwise = ANSWERED_OTHERWISE[name];
  if (otherwise !== undefined) expect(answer.status, name).toBe(otherwise);
  else expect(answer.status, `${name}: ${JSON.stringify(answer.body)}`).toBeLessThan(300);
};

/** What a host has: its files, folders, log and the jobs that run on it. */
const HOST_ACTIONS: Record<string, Action> = {
  'list files': (_rig, ask, { host }) => ask('GET', `/api/hosts/${host}/files?path=/tmp`),
  'read a file': (_rig, ask, { host }) =>
    ask('GET', `/api/hosts/${host}/files/content?path=/tmp/a`),
  'write a file': (_rig, ask, { host }) =>
    ask('PUT', `/api/hosts/${host}/files/content`, {
      path: '/tmp/a',
      content: 'x',
      baseVersion: 'v',
    }),
  'make a directory': (_rig, ask, { host }) =>
    ask('POST', `/api/hosts/${host}/files/mkdir`, { path: '/tmp/d' }),
  'rename a file': (_rig, ask, { host }) =>
    ask('POST', `/api/hosts/${host}/files/rename`, { path: '/tmp/a', to: '/tmp/b' }),
  'browse folders': (_rig, ask, { host }) => ask('GET', `/api/folders/browse?hostId=${host}`),
  'create a folder': (_rig, ask, { host }) =>
    ask('POST', `/api/folders/create?hostId=${host}&dir=/tmp/new`),
  'add a project folder': (_rig, ask, { host }) =>
    ask('POST', '/api/folders/add', { hostId: host, path: '/tmp/project' }),
  'read the log': (_rig, ask, { host }) => ask('GET', `/api/hosts/${host}/log?lines=5`),
  'read the log over the link': (rig, _ask, { host, by }) =>
    frame(rig, 'patch.host_log.response', (requestId) => ({
      type: 'patch.host_log.request',
      requestId,
      sourceChatId: by,
      host,
    })),
  'create a job': (rig, _ask, { host, chat }) =>
    job(rig, 'create', undefined, messageJob(host, chat)),
  'change a job': async (rig, _ask, { host, chat }) => {
    const made = await job(rig, 'create', undefined, messageJob(host, chat));
    const id = (made.body as { id: string }).id;
    return job(rig, 'patch', id, {
      name: 'renamed',
      action: { type: 'message', chatId: chat, prompt: 'again' },
    });
  },
  'delete a job': async (rig, _ask, { host, chat }) => {
    const made = await job(rig, 'create', undefined, messageJob(host, chat));
    return job(rig, 'delete', (made.body as { id: string }).id);
  },
};

const messageJob = (host: string, chat: string) => ({
  name: `remind ${host}`,
  trigger: { type: 'cron', expression: '0 7 * * 1-5' },
  action: { type: 'message', chatId: chat, prompt: 'go' },
});

let frames = 0;
/** A frame from the asking host and the answer the server sends it, as status and body. */
async function frame(
  rig: Rig,
  answerType: string,
  build: (requestId: string) => object,
): Promise<Answer> {
  const requestId = `f${++frames}`;
  await rig.hostLink.emit(build(requestId) as WireEvent, ASKING);
  for (let i = 0; i < 300; i++) {
    const hit = rig.hostLink.sent.find(
      (s) =>
        s.event.type === answerType && (s.event as { requestId?: string }).requestId === requestId,
    );
    if (hit) {
      const { ok, error, result } = hit.event as {
        ok?: boolean;
        error?: unknown;
        result?: unknown;
      };
      return { status: ok === false ? 400 : 200, body: ok === false ? error : result };
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no ${answerType} for ${requestId}`);
}

const job = (rig: Rig, op: string, jobId?: string, body?: object) =>
  frame(rig, 'patch.jobs.response', (requestId) => ({
    type: 'patch.jobs.request',
    requestId,
    op,
    ...(jobId === undefined ? {} : { jobId }),
    ...(body === undefined ? {} : { body }),
  }));

/** Plays both hosts: a files or folders request is answered as done, by the host it was sent to, with a home and a line of log. */
function answerAsHosts(rig: Rig): void {
  const link = rig.hostLink;
  const answer = (event: WireEvent): void => {
    const { requestId, hostId } = event as { requestId: string; hostId: string };
    if (event.type === 'patch.host_files.request') {
      void link.emit(
        {
          type: 'patch.host_files.response',
          requestId,
          hostId,
          ok: true,
          path: `/home/${hostId}`,
          to: `/home/${hostId}/to`,
          content: 'a line\n',
        } as WireEvent,
        hostId,
      );
    } else if (event.type === 'patch.folders.browse.request') {
      void link.emit(
        { type: 'patch.folders.browse.response', requestId, hostId, ok: true, entries: [] },
        hostId,
      );
    }
  };
  const sendTo = link.sendTo.bind(link);
  const send = link.send.bind(link);
  link.sendTo = (hostId, surfaceId, event) => {
    queueMicrotask(() => answer(event));
    return sendTo(hostId, surfaceId, event);
  };
  link.send = (surfaceId, event) => {
    queueMicrotask(() => answer(event));
    return send(surfaceId, event);
  };
}

describe('one network: the same answer for a thing on the asking host and on another', () => {
  let rig: Rig;
  let person: { authorization: string };
  beforeAll(async () => {
    rig = await callerRig({ hostAnswerWaitMs: 10 });
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
    for (const host of [ASKING, OTHER, 'host-c']) {
      await rig.host(host);
      rig.hostLink.addOnlineHost(host);
    }
    answerAsHosts(rig);
    person = await rig.surface('web');
    const spawned = (hostId: string, chatId: string, parentChatId?: string) =>
      rig.hostLink.emit(
        {
          type: 'chat.spawned',
          hostId,
          chatId,
          folder: '/tmp/chat',
          ...(parentChatId === undefined ? {} : { parentChatId }),
        } as WireEvent,
        hostId,
      );
    await spawned(ASKING, AGENT);
    for (const host of [ASKING, OTHER]) {
      await spawned(host, `unrelated-${host}`);
      await spawned(host, `child-${host}`, AGENT);
    }
  });
  afterAll(() => rig.close());

  const setMode = async (sensitiveActions: 'always' | 'off') => {
    const res = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: person,
      payload: accessBody(sensitiveActions),
    });
    expect(res.statusCode).toBe(200);
  };

  /** One action's answers, for the thing on the asking host and on the other. */
  const both = async (action: Action, ask: Asker, chat: (host: string) => string) => {
    const answers: Answer[] = [];
    for (const host of [ASKING, OTHER]) {
      const by = ask === asAgent ? AGENT : HOST_CALLER_ID;
      answers.push(await action(rig, ask, { host, chat: chat(host), by }));
    }
    return answers as [Answer, Answer];
  };

  const asHost: Asker = async (method, path, body) => rig.bridge(ASKING, method, path, body);
  const asAgent: Asker = async (method, path, body) =>
    rig.bridge(ASKING, method, path, body, AGENT);

  const expectSame = ([here, there]: [Answer, Answer], name: string) => {
    expect(there.status, `${name}: on ${OTHER} as on ${ASKING}`).toBe(here.status);
    expect(here.status, name).not.toBe(500);
  };

  it('a person at a host: every chat, job, folder, file and log action, allowed alike', async () => {
    for (const [name, action] of Object.entries({ ...CHAT_ACTIONS, ...HOST_ACTIONS })) {
      const answers = await both(action, asHost, (host) => `unrelated-${host}`);
      expectSame(answers, name);
      expectAllowed(answers[0], name);
    }
  });

  it('an agent when sensitive actions are always allowed: allowed alike', async () => {
    await setMode('always');
    for (const [name, action] of Object.entries({ ...CHAT_ACTIONS, ...HOST_ACTIONS })) {
      const answers = await both(action, asAgent, (host) => `unrelated-${host}`);
      expectSame(answers, name);
      expectAllowed(answers[0], name);
    }
  });

  it('an agent when sensitive actions are off: reaches the chats it started, on any host, and no others', async () => {
    await setMode('off');
    for (const [name, action] of Object.entries(CHAT_ACTIONS)) {
      const started = await both(action, asAgent, (host) => `child-${host}`);
      expectSame(started, `${name} on a chat it started`);
      expectAllowed(started[0], name);
      const unrelated = await both(action, asAgent, (host) => `unrelated-${host}`);
      expectSame(unrelated, `${name} on a chat it did not start`);
      expect(unrelated[0].status, name).toBe(403);
      expect(unrelated[1].body, name).toMatchObject({ error: 'sensitive_off' });
    }
  });

  it('a host speaks for its own chats only', async () => {
    await setMode('off');
    const pin = (from: string) =>
      rig.bridge(from, 'POST', '/api/chats/child-host-a/pin', { pinned: true }, AGENT);
    expect((await pin(ASKING)).status).toBe(200);
    // The agent is on host-a: host-b naming it reaches nothing.
    expect((await pin(OTHER)).status).toBe(403);
  });
});
