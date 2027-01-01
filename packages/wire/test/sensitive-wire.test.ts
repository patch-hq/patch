import { describe, expect, it } from 'vitest';
import {
  ApprovalRequired,
  DEFAULT_SHARED_SETTINGS,
  PermissionCheckBody,
  PROMPT_CATALOGUE,
  PROTECTED_SETTING_PATHS,
  RETIRED_SETTING_PATHS,
  SENSITIVE_ACTIONS_PROTOCOL,
  SENSITIVE_ANSWERED_LATE_PROMPT,
  SENSITIVE_DENIAL_PROMPTS,
  SENSITIVE_REFUSALS,
  START_TOOLS_OFF_PROTOCOL,
  SharedSettings,
  WIRE_PROTOCOL_VERSION,
  agentsControlChatsFor,
  cardOf,
  decode,
  encode,
  renderPrompt,
} from '../src/index.js';
import { ACCOUNTS_ALLOW_WARNING } from '../src/access/index.js';
import { SETTINGS, type ChoiceEntry } from '../src/settings/index.js';

const card = cardOf([{ action: 'chat.stop', subject: { chat: 'c1' } }], {
  chat: () => 'T',
  computer: () => 'H',
  account: () => undefined,
});

describe('the Sensitive actions setting', () => {
  it('is Ask for a new account', () => {
    expect(DEFAULT_SHARED_SETTINGS.sensitiveActions).toBe('ask');
  });

  it('is Ask for an account saved with the old switch on, whatever that said', () => {
    const { sensitiveActions: _gone, ...saved } = {
      ...DEFAULT_SHARED_SETTINGS,
      agentsControlChats: true,
    };
    expect(SharedSettings.parse(saved).sensitiveActions).toBe('ask');
  });

  it('tells an older peer true only under Always allow', () => {
    expect(agentsControlChatsFor('always')).toBe(true);
    expect(agentsControlChatsFor('ask')).toBe(false);
    expect(agentsControlChatsFor('off')).toBe(false);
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

  it('is a path of the settings, protected, and the retired switch is not the one offered', () => {
    expect(Object.keys(DEFAULT_SHARED_SETTINGS)).toContain('sensitiveActions');
    expect(PROTECTED_SETTING_PATHS).toContain('sensitiveActions');
    expect(RETIRED_SETTING_PATHS).toEqual(['agentsControlChats']);
    expect(
      Object.values(SETTINGS).some((e) => 'path' in e && e.path === 'agentsControlChats'),
    ).toBe(false);
  });
});

describe('what an agent is told', () => {
  it('has a prompt in the store for every refusal and the late answer', () => {
    for (const id of [...Object.values(SENSITIVE_DENIAL_PROMPTS), SENSITIVE_ANSWERED_LATE_PROMPT]) {
      expect(PROMPT_CATALOGUE.get(id).default.length).toBeGreaterThan(40);
    }
    expect(Object.keys(SENSITIVE_DENIAL_PROMPTS).sort()).toEqual([...SENSITIVE_REFUSALS].sort());
  });

  it('names the action in the words the person saw', () => {
    const entry = PROMPT_CATALOGUE.get('denial.sensitive-off');
    expect(renderPrompt(entry, { action: card.title })).toContain(`"${card.title}"`);
  });
});

describe('the protocol', () => {
  it('is introduced after tools start off and is within the protocol', () => {
    expect(SENSITIVE_ACTIONS_PROTOCOL).toBeGreaterThan(START_TOOLS_OFF_PROTOCOL);
    expect(SENSITIVE_ACTIONS_PROTOCOL).toBeLessThanOrEqual(WIRE_PROTOCOL_VERSION);
  });

  it('carries a card on a permission request', () => {
    const event = {
      type: 'chat.permission_request' as const,
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: card.title, args: {}, sensitive: card },
      seq: 1,
    };
    expect(decode(encode(event))).toMatchObject({
      request: { sensitive: { actionId: 'chat.stop' } },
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
    const asks = { error: 'approval_required' as const, approvalId: 'a1', expiresAt: 1, card };
    const refuses = { error: 'sensitive_off' as const, message: 'no' };
    expect(decode(encode({ ...answer, sensitive: asks }))).toMatchObject({ sensitive: asks });
    expect(decode(encode({ ...answer, sensitive: refuses }))).toMatchObject({ sensitive: refuses });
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
    ).toMatchObject({
      approvalId: 'a1',
      restricted: true,
    });
    expect(decode(encode(base))).toMatchObject({ requestId: 'q' });
  });

  it('answers a request that needs a person with the card and when it ends', () => {
    const body = {
      error: 'approval_required',
      approvalId: 'a1',
      expiresAt: 1_800_000_000_000,
      card,
    };
    expect(ApprovalRequired.parse(body).card.title).toBe(card.title);
    expect(() => ApprovalRequired.parse({ ...body, extra: 1 })).toThrow();
  });
});

describe('the check a host makes', () => {
  const body = {
    chatId: 'c1',
    uses: [{ action: 'computer.stop', subject: { computer: 'h1' } }],
    digest: 'a'.repeat(64),
  };

  it('names the chat, the actions and exactly what would run', () => {
    expect(PermissionCheckBody.safeParse(body).success).toBe(true);
    expect(PermissionCheckBody.safeParse({ ...body, uses: [] }).success).toBe(false);
    expect(PermissionCheckBody.safeParse({ ...body, digest: 'x' }).success).toBe(false);
  });

  it('has no way to say a person approved', () => {
    expect(PermissionCheckBody.safeParse({ ...body, approved: true }).success).toBe(false);
  });
});
