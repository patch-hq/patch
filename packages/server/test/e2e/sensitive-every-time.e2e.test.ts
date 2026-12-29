// What asks every time, by every way an agent has to it, whatever was always allowed: giving a listener full
// access, making every computer run a command through the Claude Code settings, letting a phone answer by itself,
// and moving where Patch Voice connects. Hooks and a webhook open to whoever posts first follow the setting.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until } from './harness.js';
import { HOST, startWhole, type Answer, type Whole } from './whole-host.js';

type Asked = { answer: Promise<Answer> };
const NOTION = { type: 'saveSecret', field: 'verification_token' };
const CHECK = { type: 'token', from: { in: 'header', name: 'x-k' } };
const HANDSHAKE = { type: 'webhook', check: CHECK, handshake: NOTION };
const claude = (settings: object) => ({ claudeSettingsJson: JSON.stringify(settings) });
const hooksOf = (command: string) => ({
  hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] },
});

let w: Whole;
let agent: string;
let n = 0;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());

const rest = (method: string, path: string, body?: unknown): Asked =>
  w.server(agent, method, path, body);
const spawn = () => ({ type: 'spawn', hostId: HOST, folder: w.folder, prompt: 'go' });
const person = async (method: string, path: string, body: object) => {
  const made = await w.app.rest(method, path, body);
  expect(made.status, `${path}: ${JSON.stringify(made.body)}`).toBeLessThan(300);
  return made.body;
};

/** What a person has made, for an agent to change. */
interface Made {
  job: string;
  address: string;
  hook: string;
}
const make = async (): Promise<Made> => {
  const name = `Made ${++n}`;
  const { address } = (await person('POST', '/api/addresses', {
    name,
    check: CHECK,
    handshake: NOTION,
  })) as { address: { id: string } };
  const trigger = { type: 'webhook', address: address.id };
  const job = await person('POST', '/api/jobs', { name, trigger, action: spawn() });
  const script = { command: 'true' };
  const hook = await person('POST', '/api/hooks', {
    name,
    when: 'user_message',
    kind: 'script',
    script,
    enabled: false,
  });
  await person('PATCH', '/api/settings', {
    ...claude(hooksOf('first')),
    agentsCanCall: true,
    agentCallAutoAnswer: false,
    voiceAppAddress: 'https://first.example',
  });
  return { job: job['id'] as string, address: address.id, hook: hook['id'] as string };
};

const ASKS: [string, (m: Made) => Asked | Promise<Asked>][] = [
  [
    'full access for a job',
    (m) => rest('PUT', `/api/jobs/${m.job}/outside-access`, { full: true }),
  ],
  [
    'full access for a subscription',
    async (m) => {
      const listening = await w.call(agent, '/internal/webhooks/subscribe', {
        webhook: m.address,
        filter: 'true',
        description: 'News',
      }).answer;
      expect(listening.status, JSON.stringify(listening.body)).toBe(200);
      const id = (listening.body['subscription'] as { id: string }).id;
      return rest('PUT', `/api/jobs/${id}/outside-access`, { full: true });
    },
  ],
  [
    'a command in the Claude Code settings',
    () =>
      rest(
        'PATCH',
        '/api/settings',
        claude({ ...hooksOf('first'), statusLine: { type: 'command', command: 'second' } }),
      ),
  ],
  [
    'the same by the other settings address',
    () =>
      rest(
        'PATCH',
        '/api/settings/shared',
        claude({ ...hooksOf('second'), statusLine: { type: 'command', command: 'second' } }),
      ),
  ],
  ['auto-answer turned on', () => rest('PATCH', '/api/settings', { agentCallAutoAnswer: true })],
  [
    'auto-answer turned on among ordinary settings',
    () =>
      rest('PATCH', '/api/settings/shared', { questionExpiry: true, agentCallAutoAnswer: true }),
  ],
  [
    'agent calls turned on with auto-answer on',
    async () => {
      await person('PATCH', '/api/settings', { agentsCanCall: false, agentCallAutoAnswer: true });
      return rest('PATCH', '/api/settings', { agentsCanCall: true });
    },
  ],
  [
    'agent calls and auto-answer turned on together',
    async () => {
      await person('PATCH', '/api/settings', { agentsCanCall: false, agentCallAutoAnswer: false });
      return rest('PATCH', '/api/settings', { agentsCanCall: true, agentCallAutoAnswer: true });
    },
  ],
  [
    'a new address for Patch Voice',
    () => rest('PATCH', '/api/settings', { voiceAppAddress: 'https://second.example' }),
  ],
  [
    'a new address among ordinary settings',
    () =>
      rest('PATCH', '/api/settings/shared', {
        voiceAppAddress: 'https://second.example',
        questionExpiry: true,
      }),
  ],
];

const RUNS_UNASKED: [string, (m: Made) => Asked | Promise<Asked>][] = [
  ['arming a handshake', (m) => rest('POST', `/api/addresses/${m.address}/arm-handshake`)],
  [
    'a webhook made with a sender that sets its secret',
    () => rest('POST', '/api/addresses', { name: `N ${++n}`, preset: 'notion' }),
  ],
  [
    'a webhook made with a handshake of its own',
    () => rest('POST', '/api/addresses', { name: `N ${++n}`, check: CHECK, handshake: NOTION }),
  ],
  [
    'the webhook tool',
    () => w.call(agent, '/internal/webhooks/create', { name: `N ${++n}`, sender: 'Notion' }),
  ],
  [
    'a job made with a handshake',
    () => rest('POST', '/api/jobs', { name: `J ${++n}`, trigger: HANDSHAKE, action: spawn() }),
  ],
  [
    'a job given a handshake',
    (m) =>
      rest('PATCH', `/api/jobs/${m.job}`, { trigger: { ...HANDSHAKE, addressName: `N ${++n}` } }),
  ],
  [
    'the job command',
    () =>
      w.call(agent, '/internal/jobs', {
        name: `J ${++n}`,
        trigger: HANDSHAKE,
        action: spawn(),
        ownerChatId: agent,
      }),
  ],
  [
    'a new hook',
    () =>
      rest('POST', '/api/hooks', {
        name: `H ${++n}`,
        when: 'user_message',
        kind: 'script',
        script: { command: 'true' },
      }),
  ],
  ['an edited hook', (m) => rest('PATCH', `/api/hooks/${m.hook}`, { script: { command: 'ls' } })],
  ['a hook turned on by an edit', (m) => rest('PATCH', `/api/hooks/${m.hook}`, { enabled: true })],
  ['a hook turned on', (m) => rest('POST', `/api/hooks/${m.hook}/enable`)],
  [
    'a hook in the Claude Code settings',
    () => rest('PATCH', '/api/settings', { ...claude(hooksOf('second')), questionExpiry: true }),
  ],
  ['access taken', (m) => rest('PUT', `/api/jobs/${m.job}/outside-access`, { full: false })],
  ['a hook turned off', (m) => rest('POST', `/api/hooks/${m.hook}/disable`)],
  [
    'a hook turned off by an edit',
    (m) => rest('PATCH', `/api/hooks/${m.hook}`, { enabled: false }),
  ],
  ['a hook deleted', (m) => rest('DELETE', `/api/hooks/${m.hook}`)],
  [
    'a webhook with a secret',
    () =>
      rest('POST', '/api/addresses', {
        name: `N ${++n}`,
        check: CHECK,
        handshake: NOTION,
        secret: 's',
      }),
  ],
  [
    'the rest of the Claude Code settings',
    () => rest('PATCH', '/api/settings', claude({ ...hooksOf('first'), language: 'french' })),
  ],
  [
    'an MCP server for every chat',
    () =>
      rest('PATCH', '/api/settings', {
        harnessMcpServers: [
          { name: 'docs', enabled: true, voice: false, command: 'docs-server', args: [], env: {} },
        ],
      }),
  ],
  ['hooks taken out of them', () => rest('PATCH', '/api/settings', claude({}))],
  ['agent calls turned off', () => rest('PATCH', '/api/settings', { agentsCanCall: false })],
  [
    'auto-answer turned on with agent calls off',
    () => rest('PATCH', '/api/settings', { agentCallAutoAnswer: true }),
  ],
  [
    'auto-answer turned off as agent calls are turned on',
    () => rest('PATCH', '/api/settings', { agentsCanCall: true, agentCallAutoAnswer: false }),
  ],
  [
    'the address Patch Voice already has',
    () => rest('PATCH', '/api/settings', { voiceAppAddress: 'https://first.example' }),
  ],
  [
    'the address of Patch Voice cleared',
    () => rest('PATCH', '/api/settings', { voiceAppAddress: '' }),
  ],
];

const expectCard = async (asked: Asked): Promise<void> => {
  const card = await w.app.card();
  expect(card.request.sensitive.canAlways).toBe(false);
  w.app.answer(card, 'deny');
  expect((await asked.answer).body['error']).toBe('approval_denied');
};

describe.each(['the setting', 'its chat'])('always allowed by %s', (by) => {
  let made: Made;
  beforeAll(async () => {
    agent = await w.app.chat(`Allowed by ${by}`);
    made = await make();
    await w.app.settings({ sensitiveActions: by === 'the setting' ? 'always' : 'ask' });
    if (by === 'the setting') return;
    for (const ordinary of [
      rest('GET', '/api/jobs'),
      rest('GET', '/api/addresses'),
      rest('PATCH', '/api/settings', { questionExpiry: false }),
    ]) {
      await w.app.answers('approve_with_session_allow');
      expect((await ordinary.answer).status).toBe(200);
    }
  });
  it.each(ASKS)('%s still asks', async (_, door) => {
    await expectCard(await door(made));
  });

  it.each(RUNS_UNASKED)('%s does not', async (_, door) => {
    const shown = w.app.cards().length;
    const { status, body } = await (await door(made)).answer;
    expect(status, JSON.stringify(body)).toBeLessThan(300);
    expect(w.app.cards()).toHaveLength(shown);
  });
});

it('one approval is for one change, and always is refused', async () => {
  await w.app.settings({ sensitiveActions: 'always' });
  await make();
  const move = () => rest('PATCH', '/api/settings', { voiceAppAddress: `https://${++n}.example` });
  const first = move();
  const card = await w.app.card();
  const refusals = () => w.app.seen.filter((e) => e.type === 'chat.error').length;
  const before = refusals();
  w.app.answer(card, 'approve_with_session_allow');
  await until(() => refusals() > before, 5000, 'always allow is refused');
  w.app.answer(card, 'approve');
  expect((await first.answer).status).toBe(200);
  await expectCard(move());
});

it('under Ask, a mixed settings write is one card with every new value, and it is not made until approved', async () => {
  await make();
  await w.app.settings({ sensitiveActions: 'ask', questionExpiry: false });
  const settings = async () => (await w.app.rest('GET', '/api/settings/shared')).body['settings'];
  const wanted = {
    questionExpiry: true,
    agentCallAutoAnswer: true,
    voiceAppAddress: 'https://second.example',
  };
  const asked = rest('PATCH', '/api/settings', wanted);
  const card = await w.app.card();
  expect(card.request.sensitive.canAlways).toBe(false);
  const lines = card.request.sensitive.details.map((d) => `${d.label}: ${d.value}`);
  expect(lines).toEqual(
    expect.arrayContaining([
      'questionExpiry: true',
      'agentCallAutoAnswer: true',
      'voiceAppAddress: https://second.example',
    ]),
  );
  expect(lines.filter((l) => l.startsWith('Also: '))).toHaveLength(2);
  expect(await settings()).toMatchObject({
    questionExpiry: false,
    agentCallAutoAnswer: false,
    voiceAppAddress: 'https://first.example',
  });
  w.app.answer(card, 'approve');
  expect((await asked.answer).status).toBe(200);
  expect(await settings()).toMatchObject(wanted);
});

it('Off refuses all of them, and shows nobody a card', async () => {
  const made = await make();
  await w.app.settings({ sensitiveActions: 'off' });
  const shown = w.app.cards().length;
  for (const asked of [
    rest('PUT', `/api/jobs/${made.job}/outside-access`, { full: true }),
    rest('POST', `/api/addresses/${made.address}/arm-handshake`),
    rest('POST', `/api/hooks/${made.hook}/enable`),
    rest('PATCH', '/api/settings', { agentCallAutoAnswer: true }),
    rest('PATCH', '/api/settings', { voiceAppAddress: 'https://second.example' }),
  ]) {
    expect((await asked.answer).body['error']).toBe('sensitive_off');
  }
  expect(w.app.cards()).toHaveLength(shown);
});
