import { describe, expect, test } from 'vitest';
import {
  ACCESS_SETTINGS,
  agentAccessFromSensitiveActions,
  AgentAccess,
  DEFAULT_AGENT_ACCESS,
  legacyCard,
  NOT_RUN,
  PermissionLine,
  permissionLineOf,
  permissionLinePrompt,
  sensitiveActionsOf,
  cardOf,
  ApprovalRequired,
  CheckBody,
  type Use,
} from '../../src/access/index.js';
import {
  EVENT_SCHEMAS,
  PROMPT_CATALOGUE,
  DEFAULT_SHARED_SETTINGS,
  SharedSettings,
  sentBy,
  SensitiveCard,
  SystemLine,
  WIRE_PROTOCOL_VERSION,
  AGENT_ACCESS_PROTOCOL,
  type WireEventType,
} from '../../src/index.js';

const names = {
  chat: (id: string) => id,
  computer: (id: string) => id,
  account: (id: string) => id,
};

describe('the Permission line', () => {
  const allowed = {
    requestId: 'r1',
    title: 'Run a command',
    outcome: 'allowed',
    ran: 'yes',
  } as const;

  test('each way it can end picks a prompt of the catalogue and what it is given', () => {
    expect(permissionLinePrompt(allowed, 'done')).toEqual({
      id: 'agent.permission-ran',
      slots: { action: 'Run a command', result: 'done' },
    });
    const cases = [
      [{ ...allowed, ran: 'no', reason: NOT_RUN.signedOut }, 'agent.permission-signed-out'],
      [{ ...allowed, ran: 'no', reason: NOT_RUN.aimed }, 'agent.permission-aimed'],
      [{ ...allowed, ran: 'no', reason: 'The folder has moved' }, 'agent.permission-not-run'],
      [{ ...allowed, ran: 'no' }, 'agent.permission-retry'],
      [{ ...allowed, ran: 'unknown' }, 'agent.permission-unknown'],
      [
        { requestId: 'r1', title: 'Delete a job', outcome: 'denied', ran: 'no' },
        'agent.permission-denied',
      ],
      [
        {
          requestId: 'r1',
          title: 'Delete a job',
          outcome: 'denied',
          ran: 'no',
          reason: 'no thanks',
        },
        'agent.permission-denied-reason',
      ],
    ] as const;
    for (const [line, id] of cases) {
      const { id: chosen, slots } = permissionLinePrompt(line);
      expect(chosen).toBe(id);
      // Every prompt the builder can pick is in the catalogue, and is given all its slots.
      const entry = PROMPT_CATALOGUE.get(id);
      expect(Object.keys(slots).sort()).toEqual(entry.slots.map((s) => s.name).sort());
    }
  });

  test('a line is a system line with a body, and nothing else is accepted in it', () => {
    const line = permissionLineOf(allowed, 'The person allowed "Run a command".');
    expect(SystemLine.parse(line)).toEqual(line);
    expect(() => SystemLine.parse({ ...line, extra: 1 })).toThrow();
    expect(() => PermissionLine.parse({ ...allowed, ran: 'maybe' })).toThrow();
  });

  test('no event a surface may send can carry a line', () => {
    for (const type of Object.keys(EVENT_SCHEMAS) as WireEventType[]) {
      if (!sentBy('surface', type)) continue;
      const shape = (EVENT_SCHEMAS[type] as unknown as { shape: Record<string, unknown> }).shape;
      expect(Object.keys(shape), type).not.toContain('line');
    }
  });
});

describe('agent access settings', () => {
  test('a new account starts with Ask for patch and accounts, Allow for the browser and devices', () => {
    expect(DEFAULT_SHARED_SETTINGS.agentAccess).toEqual(DEFAULT_AGENT_ACCESS);
    const { agentAccess: _, ...without } = DEFAULT_SHARED_SETTINGS;
    expect(SharedSettings.parse(without).agentAccess).toEqual(DEFAULT_AGENT_ACCESS);
    expect(DEFAULT_AGENT_ACCESS).toEqual({
      patch: 'ask',
      accounts: 'ask',
      browser: 'allow',
      devices: 'allow',
    });
    expect(() => AgentAccess.parse({ ...DEFAULT_AGENT_ACCESS, screen: 'ask' })).toThrow();
  });

  test('an account from before takes patch from sensitiveActions, and accounts is Off only where that was off', () => {
    expect(agentAccessFromSensitiveActions('off')).toEqual({
      ...DEFAULT_AGENT_ACCESS,
      patch: 'off',
      accounts: 'off',
    });
    expect(agentAccessFromSensitiveActions('ask')).toEqual(DEFAULT_AGENT_ACCESS);
    expect(agentAccessFromSensitiveActions('always')).toEqual({
      ...DEFAULT_AGENT_ACCESS,
      patch: 'allow',
    });
  });

  test('older apps are sent sensitiveActions worked out from patch', () => {
    const of = Object.fromEntries(
      ACCESS_SETTINGS.map((s) => [s, sensitiveActionsOf({ ...DEFAULT_AGENT_ACCESS, patch: s })]),
    );
    expect(of).toEqual({ off: 'off', ask: 'ask', allow: 'always' });
  });

  test('permission modes are kept for each provider', () => {
    const modes = { claude: 'auto', codex: 'default' };
    expect(
      SharedSettings.parse({ ...DEFAULT_SHARED_SETTINGS, permissionModes: modes }).permissionModes,
    ).toEqual(modes);
    expect(() =>
      SharedSettings.parse({ ...DEFAULT_SHARED_SETTINGS, permissionModes: { claude: 'sudo' } }),
    ).toThrow();
  });

  test('the protocol is 36, and a host below it is too old to ask', () => {
    expect(WIRE_PROTOCOL_VERSION).toBe(36);
    expect(AGENT_ACCESS_PROTOCOL).toBe(36);
  });
});

describe('what passes between a host and the server', () => {
  const use = { request: 'chat.delete', subject: { chat: 'c' } } as Use;

  test('the answer that asks for a person names the card and its levels', () => {
    const card = cardOf([use], names);
    const answer = { error: 'approval_required', approvalId: 'a1', card, levels: [] };
    expect(ApprovalRequired.parse(answer)).toEqual(answer);
    expect(() => ApprovalRequired.parse({ ...answer, expiresAt: 1 })).toThrow();
  });

  test('a check names requests, and one without a request is refused', () => {
    const body = { chatId: 'c', uses: [use], digest: 'a'.repeat(64) };
    expect(CheckBody.parse(body)).toEqual(body);
    expect(() => CheckBody.parse({ ...body, uses: [{ request: 'nope', subject: {} }] })).toThrow();
    expect(() => CheckBody.parse({ ...body, uses: [] })).toThrow();
  });

  test('an app below 36 is sent a card it can read, which it can never always allow', () => {
    const legacy = legacyCard(cardOf([use], names));
    expect(SensitiveCard.parse(legacy)).toEqual(legacy);
    expect(legacy).toMatchObject({
      actionId: 'chat.delete',
      area: 'account',
      title: 'Delete a chat',
      canAlways: false,
    });
  });
});
