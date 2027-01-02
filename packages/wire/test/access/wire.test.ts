import { describe, expect, it } from 'vitest';
import {
  AGENT_ACCESS_PROTOCOL,
  DEFAULT_SHARED_SETTINGS,
  PROMPT_CATALOGUE,
  SharedSettings,
  WIRE_PROTOCOL_VERSION,
  decode,
  encode,
  renderPrompt,
} from '../../src/index.js';
import {
  ACCOUNTS_ALLOW_WARNING,
  ApprovalRequired,
  CheckBody,
  PERSON_ONLY_SETTINGS,
  REFUSALS,
  REFUSAL_PROMPTS,
  RETIRED_SETTINGS,
  cardOf,
  type Use,
} from '../../src/access/index.js';
import { SETTINGS, type ChoiceEntry } from '../../src/settings/index.js';

const uses: [Use, ...Use[]] = [{ request: 'chat.stop', subject: { chat: 'c1' } }];
const card = cardOf(uses, { chat: () => 'T', computer: () => 'H', account: () => undefined });

describe('the Agent access setting', () => {
  it('is Ask for Patch for a new account, and an account saved before it gets that', () => {
    expect(DEFAULT_SHARED_SETTINGS.agentAccess.patch).toBe('ask');
    const { agentAccess: _gone, ...saved } = DEFAULT_SHARED_SETTINGS;
    expect(SharedSettings.parse(saved).agentAccess.patch).toBe('ask');
  });

  it('is offered as Off, Ask and Allow, with the warning on Allow for accounts only', () => {
    const options = (id: 'access-patch' | 'access-accounts') =>
      (SETTINGS[id] as ChoiceEntry).options as readonly {
        value: string;
        label: string;
        confirm?: unknown;
      }[];
    expect(options('access-accounts').map((o) => [o.value, o.label])).toEqual([
      ['off', 'Off'],
      ['ask', 'Ask'],
      ['allow', 'Allow'],
    ]);
    expect(options('access-accounts')[2]?.confirm).toEqual(ACCOUNTS_ALLOW_WARNING);
    expect(options('access-patch').some((o) => o.confirm !== undefined)).toBe(false);
  });

  it('keeps what widens it to a person, and refuses the settings it replaced', () => {
    expect(PERSON_ONLY_SETTINGS).toEqual(
      expect.arrayContaining(['agentAccess', 'permissionModes', 'outsideContent']),
    );
    expect(RETIRED_SETTINGS).toEqual(['sensitiveActions', 'agentsControlChats']);
    expect(
      Object.values(SETTINGS).some((e) => 'path' in e && e.path === 'agentsControlChats'),
    ).toBe(false);
  });
});

describe('what an agent is told', () => {
  it('has a prompt in the store for every refusal', () => {
    for (const id of Object.values(REFUSAL_PROMPTS)) {
      expect(PROMPT_CATALOGUE.get(id).default.length).toBeGreaterThan(40);
    }
    expect(Object.keys(REFUSAL_PROMPTS).sort()).toEqual([...REFUSALS].sort());
  });

  it('names the request in the words the person saw', () => {
    const entry = PROMPT_CATALOGUE.get('denial.sensitive-off');
    expect(renderPrompt(entry, { action: card.title })).toContain(`"${card.title}"`);
  });
});

describe('the protocol', () => {
  it('is within the wire protocol', () => {
    expect(AGENT_ACCESS_PROTOCOL).toBeLessThanOrEqual(WIRE_PROTOCOL_VERSION);
  });

  it('carries the card on a permission request', () => {
    const event = {
      type: 'chat.permission_request' as const,
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: card.title, args: {}, access: card },
      seq: 1,
    };
    expect(decode(encode(event))).toMatchObject({
      request: { access: { request: 'chat.stop' } },
    });
  });

  it('carries a card or a refusal on the answer to a request between chats', () => {
    const answer = {
      type: 'patch.stop.response' as const,
      requestId: 'q',
      sourceChatId: 'c2',
      targetChatId: 'c1',
      ok: false,
    };
    const asks = { error: 'approval_required' as const, approvalId: 'a1', card, levels: [] };
    const refuses = { error: 'sensitive_off' as const, message: 'no' };
    expect(decode(encode({ ...answer, access: asks }))).toMatchObject({ access: asks });
    expect(decode(encode({ ...answer, access: refuses }))).toMatchObject({ access: refuses });
  });

  it('carries an approval and the restricted mark on an api request, both optional', () => {
    const base = {
      type: 'patch.api.request' as const,
      requestId: 'q',
      method: 'POST' as const,
      path: '/api/x',
    };
    expect(
      decode(encode({ ...base, chatId: 'c1', approvalId: 'a1', restricted: true })),
    ).toMatchObject({ approvalId: 'a1', restricted: true });
    expect(decode(encode(base))).toMatchObject({ requestId: 'q' });
  });

  it('answers a request that needs a person with the card, and nothing more', () => {
    const body = { error: 'approval_required', approvalId: 'a1', card, levels: [] };
    expect(ApprovalRequired.parse(body).card.title).toBe(card.title);
    expect(() => ApprovalRequired.parse({ ...body, extra: 1 })).toThrow();
  });
});

describe('the check a host makes', () => {
  const body = { chatId: 'c1', uses, digest: 'a'.repeat(64) };

  it('names the chat, the requests and exactly what would run', () => {
    expect(CheckBody.safeParse(body).success).toBe(true);
    expect(CheckBody.safeParse({ ...body, uses: [] }).success).toBe(false);
    expect(CheckBody.safeParse({ ...body, digest: 'x' }).success).toBe(false);
  });

  it('has no way to say a person approved', () => {
    expect(CheckBody.safeParse({ ...body, approved: true }).success).toBe(false);
  });
});

describe('what an agent sent that the request has no words for', () => {
  const names = { chat: () => 'T', computer: () => 'H', account: () => undefined };
  const shownOf = (sent: Record<string, string>) => cardOf(uses, names, { sent }).details;

  it('is shown as the agent’s words, set apart, under a label that cannot pass for Patch’s', () => {
    expect(shownOf({ 'Seen by': 'Only you' })).toContainEqual({
      label: 'Sent: Seen by',
      value: 'Only you',
      kind: 'quote',
    });
  });

  it('is never left out because its value appears in what is shown', () => {
    const details = cardOf(uses, names, { sent: { admin: 'true', chat: 'T' } }).details;
    expect(details.map((d) => d.label)).toEqual(
      expect.arrayContaining(['Sent: admin', 'Sent: chat']),
    );
  });
});
