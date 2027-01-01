import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ACTION_IDS,
  ACTIONS,
  SENSITIVE_ACTIONS_PROTOCOL,
  type ChatSummary,
  type WireEvent,
} from '@patch/wire';
import type { Permission, Request } from '../../src/permissions/permit.js';
import { use } from '../../src/permissions/stance.js';
import { cardFrom, permissionsRig, surfaceCaller } from '../helpers/permissions-rig.js';

const row = (chatId: string, over: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    chatId,
    hostId: 'h1',
    name: `The ${chatId} chat`,
    folder: '/w',
    status: 'active',
    ...over,
  }) as ChatSummary;

const rows: Record<string, ChatSummary> = Object.fromEntries(
  [
    row('me'),
    row('child', { parentChatId: 'me' }),
    row('helper', { subagentOf: 'me' }),
    row('grandchild', { parentChatId: 'child' }),
    row('other'),
    row('far', { hostId: 'h2' }),
  ].map((r) => [r.chatId, r]),
);

const rig = () => permissionsRig((id) => rows[id]);
const send = (chat: string, text = 'hello', over: Partial<Request> = {}): Request => ({
  asker: { hostId: 'h1', chatId: 'me' },
  uses: [use('chat.send', { chat, text })],
  runs: { text },
  ...over,
});
const as = (chatId: string, over: object = {}) => ({ asker: { hostId: 'h1', chatId, ...over } });
const why = (p: Permission): string => (p.ok ? 'ok' : p.refusal.error);

describe('the chat a card is shown on', () => {
  const nested: Record<string, ChatSummary> = {
    ...rows,
    deep: row('deep', { subagentOf: 'helper', name: 'Digger' }),
    ring: row('ring', { subagentOf: 'ring2' }),
    ring2: row('ring2', { subagentOf: 'ring' }),
  };
  const asking = (r: ReturnType<typeof rig>, chatId: string) =>
    r.permissions.permit(send('other', 'x', as(chatId)));

  it('is the one a person has open, past every subagent between, naming the one that asked; what is allowed there covers it', async () => {
    const r = permissionsRig((id) => nested[id]);
    const { approvalId, card } = cardFrom(await asking(r, 'deep'));
    expect(card.askedBy).toBe('Digger');
    expect(cardFrom(await asking(r, 'me')).card.askedBy).toBeUndefined();
    expect(r.approvals.waiting(approvalId)?.cardChatId).toBe('me');
    r.allowances.allow('me', 'other-chats');
    expect(await asking(r, 'deep')).toEqual({ ok: true });
    const sees = await r.permissions.sees({ hostId: 'h1', chatId: 'deep' });
    expect(sees(rows['other']!)).toBe(true);
  });

  it('is found even where the records go round in a ring', async () => {
    const r = permissionsRig((id) => nested[id]);
    expect(why(await asking(r, 'ring'))).toBe('approval_required');
  });
});

describe('naming the chats a request reaches', () => {
  const title = 'A long title shared by both chats '.repeat(5).trim();
  const twin = (chatId: string) => row(chatId, { name: title });
  const reaching = (chats: string[]) =>
    permissionsRig((id) => rows[id] ?? twin(id)).permissions.permit({
      asker: { hostId: 'h1', chatId: 'me' },
      uses: chats.map((chat) =>
        use('chat.change', { chat, change: 'Delete it' }),
      ) as Request['uses'],
      runs: chats,
    });
  const chatLines = (p: Permission) =>
    cardFrom(p)
      .card.details.filter((d) => d.label === 'Chat')
      .map((d) => d.value);

  it('tells two chats of one title apart by their ids, whole however long the title', async () => {
    const lines = chatLines(await reaching(['01TWINA', '01TWINB']));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^A long title.* \(01TWINA\)$/);
    expect(lines[1]).toMatch(/^A long title.* \(01TWINB\)$/);
  });

  it('names a chat on its own by its title alone', async () => {
    expect(chatLines(await reaching(['other']))).toEqual(['The other chat']);
  });
});

describe('who may ask, and what is asked about', () => {
  it('refuses a chat that is not on the computer that speaks for it, whatever the setting', async () => {
    const { permissions, state } = rig();
    state.mode = 'always';
    for (const chatId of ['far', 'nobody', 'cli']) {
      expect(why(await permissions.permit(send('other', 'x', as(chatId))))).toBe(
        'never_for_agents',
      );
    }
  });

  it('reaches its parent, children and subagents without asking, and nobody further', async () => {
    const { permissions } = rig();
    for (const chat of ['me', 'child', 'helper']) {
      expect(await permissions.permit(send(chat))).toEqual({ ok: true });
    }
    for (const chat of ['grandchild', 'other', 'far']) {
      expect(why(await permissions.permit(send(chat)))).toBe('approval_required');
    }
  });

  it('a subagent only reads the chat it works for unasked, whatever else an action does to it', async () => {
    const FIELDS = {
      ...{ change: 'x', text: 'x', what: 'recent', until: 'x', template: 'x', saved: 'x' },
      ...{ method: 'POST', path: '/api/chats/x/decisions/x' },
      ...{ chat: 'me', fromChat: 'helper', toChat: 'me' },
    };
    for (const action of ACTION_IDS) {
      const fields = (ACTIONS[action].subject as z.AnyZodObject).shape;
      if (!('chat' in fields) && !('toChat' in fields)) continue;
      const subject = Object.fromEntries(Object.entries(FIELDS).filter(([name]) => name in fields));
      const asked = send('me', 'x', { ...as('helper'), uses: [use(action, subject)] });
      expect(why(await rig().permissions.permit(asked)), action).toBe(
        action === 'chat.read' ? 'ok' : 'approval_required',
      );
    }
  });

  it('takes a chat it has no record of for nobody’s own', async () => {
    const { permissions, state } = rig();
    expect(why(await permissions.permit(send('nobody')))).toBe('approval_required');
    state.mode = 'off';
    expect(why(await permissions.permit(send('nobody')))).toBe('sensitive_off');
    const uses = ['me', 'nobody'].map((chat) => use('chat.stop', { chat })) as Request['uses'];
    expect(why(await permissions.permit(send('me', 'x', { uses })))).toBe('sensitive_off');
  });

  it('asks about what is open to any chat only in a turn outside content started', async () => {
    const { permissions, state } = rig();
    const open = { uses: [use('webhook.read', { what: 'All' })], freeInOrdinary: true } as const;
    for (const mode of ['ask', 'always'] as const) {
      state.mode = mode;
      const ordinary = { ...open, uses: [...open.uses] } as Partial<Request>;
      expect(await permissions.permit(send('me', 'x', ordinary))).toEqual({ ok: true });
      const outside = send('me', 'x', { ...ordinary, ...as('me', { restricted: true }) });
      expect(why(await permissions.permit(outside)), mode).toBe('approval_required');
    }
  });

  it('asks about its own chat where being its own is not reason enough', async () => {
    const { permissions } = rig();
    expect(why(await permissions.permit(send('me', 'x', { lineage: 'not-enough' })))).toBe(
      'approval_required',
    );
  });

  it('a turn outside content started asks as any other does, once the account lets it follow its settings', async () => {
    const { permissions, state } = rig();
    state.outsideContent = 'settings';
    const asked = () => permissions.permit(send('other', 'x', as('me', { restricted: true })));
    state.mode = 'always';
    expect(why(await asked())).toBe('ok');
    state.mode = 'ask';
    expect(why(await asked())).toBe('approval_required');
  });

  it('a turn outside content started only reads its lineage, itself included, whatever the setting', async () => {
    const restricted = as('me', { restricted: true });
    const CHAT = {
      change: 'x',
      text: 'x',
      what: 'recent',
      until: 'x',
      fromChat: 'me',
      toChat: 'me',
      template: 'x',
      saved: 'x',
      method: 'POST',
      path: '/api/chats/x/decisions/x',
    };
    for (const mode of ['ask', 'always'] as const) {
      for (const chat of ['me', 'child', 'helper']) {
        // Every action that reaches a chat, so that one added later is held to this too.
        for (const action of ACTION_IDS) {
          const fields = (ACTIONS[action].subject as z.AnyZodObject).shape;
          if (!('chat' in fields) && !('toChat' in fields)) continue;
          const subject = Object.fromEntries(
            Object.entries({ ...CHAT, chat, toChat: chat }).filter(([name]) => name in fields),
          );
          const { permissions, state } = rig();
          state.mode = mode;
          const asked = send(chat, 'x', { ...restricted, uses: [use(action, subject)] });
          expect(why(await permissions.permit(asked)), `${mode} ${action} ${chat}`).toBe(
            action === 'chat.read' ? 'ok' : 'approval_required',
          );
        }
      }
    }
  });

  it('a turn outside content started may send what carries its mark, and only that', async () => {
    const { permissions } = rig();
    const marked = { ...as('me', { restricted: true }), lineage: 'marked' as const };
    expect(why(await permissions.permit(send('child', 'x', marked)))).toBe('ok');
    expect(why(await permissions.permit(send('other', 'x', marked)))).toBe('approval_required');
    const wake = use('chat.change', { chat: 'child', change: 'Bring it back from the archive' });
    const both = send('child', 'x', marked);
    both.uses.push(wake);
    expect(why(await permissions.permit(both))).toBe('approval_required');
  });

  it('a turn outside content started may stop a chat it started, until anyone else gives that chat work', async () => {
    const { permissions, restrictedTurns } = rig();
    const stop = (chat: string) =>
      send(chat, 'x', { ...as('me', { restricted: true }), uses: [use('chat.stop', { chat })] });
    const input = (over: object) =>
      restrictedTurns.delivered({ type: 'chat.input', chatId: 'child', ...over } as WireEvent);
    expect(why(await permissions.permit(stop('child')))).toBe('approval_required');
    // A message to a chat a person started does not make it one of these.
    input({ restricted: true });
    expect(why(await permissions.permit(stop('child')))).toBe('approval_required');

    permissions.startedRestricted('child');
    expect(why(await permissions.permit(stop('child')))).toBe('ok');
    input({ restricted: true });
    expect(why(await permissions.permit(stop('child')))).toBe('ok');
    input({});
    input({ restricted: true });
    expect(why(await permissions.permit(stop('child')))).toBe('approval_required');
    // Nor is one it did not start its own to stop.
    permissions.startedRestricted('other');
    expect(why(await permissions.permit(stop('other')))).toBe('approval_required');
  });

  it('refuses when Off, even a chat always allowed', async () => {
    const { permissions, state, allowances } = rig();
    allowances.allow('me', 'other-chats');
    state.mode = 'off';
    expect(why(await permissions.permit(send('other')))).toBe('sensitive_off');
  });

  it('asks about input to the Patch app under Always allow and in a chat always allowed the area', async () => {
    const { permissions, state, allowances } = rig();
    const screen = (over: object) =>
      permissions.permit({
        ...send('other'),
        uses: [use('computer.screen', { computer: 'h1', change: 'Click', ...over })],
      });
    allowances.allow('me', 'computers');
    for (const mode of ['ask', 'always'] as const) {
      state.mode = mode;
      expect(cardFrom(await screen({ patch: true })).card.canAlways).toBe(false);
      expect(why(await screen({}))).toBe('ok');
    }
    state.mode = 'off';
    expect(why(await screen({ patch: true }))).toBe('sensitive_off');
  });

  it('tells an older computer to update, but only where a person would be asked', async () => {
    const { permissions, state } = rig();
    state.protocol = 23;
    expect(why(await permissions.permit(send('other')))).toBe('host_too_old');
    expect(why(await permissions.permit(send('child')))).toBe('ok');
    state.mode = 'always';
    expect(why(await permissions.permit(send('other')))).toBe('ok');
  });

  it('refuses what is too long to read on a card, and says which part', async () => {
    const { permissions } = rig();
    const refused = await permissions.permit(send('other', 'x'.repeat(20_001)));
    expect(refused).toMatchObject({ refusal: { error: 'approval_too_long' } });
    expect((refused as { refusal: { message: string } }).refusal.message).toContain('Message');
  });

  it("puts a subagent's card on its parent's chat, and uses the parent's allowance", async () => {
    const { permissions, approvals, allowances } = rig();
    const { approvalId } = cardFrom(await permissions.permit(send('other', 'x', as('helper'))));
    expect(approvals.waiting(approvalId)?.cardChatId).toBe('me');
    allowances.allow('me', 'other-chats');
    expect(why(await permissions.permit(send('other', 'x', as('helper'))))).toBe('ok');
    expect(why(await permissions.permit(send('other', 'x', as('child'))))).toBe(
      'approval_required',
    );
  });

  it('covers a request that crosses areas only when both are allowed', async () => {
    const { permissions, allowances } = rig();
    const both = send('other', 'x', {
      uses: [
        use('chat.send', { chat: 'other', text: 'x' }),
        use('account.accounts', { change: 'y' }),
      ],
    });
    allowances.allow('me', 'other-chats');
    expect(cardFrom(await permissions.permit(both)).card.canAlways).toBe(false);
    allowances.allow('me', 'account');
    expect(why(await permissions.permit(both))).toBe('ok');
  });
});

describe('an approval', () => {
  const approved = async (r: ReturnType<typeof rig>, request: Request) => {
    const { approvalId } = cardFrom(await r.permissions.permit(request));
    r.answer(approvalId);
    return { ...request, asker: { ...request.asker, approvalId } };
  };

  it('runs once, as the person who gave it', async () => {
    const r = rig();
    const again = await approved(r, send('other'));
    expect(await r.permissions.permit(again)).toEqual({ ok: true, approver: surfaceCaller() });
    expect(why(await r.permissions.permit(again))).toBe('approval_used');
  });

  it('is used up by one of two requests that arrive together', async () => {
    const r = rig();
    const again = await approved(r, send('other'));
    const both = await Promise.all([r.permissions.permit(again), r.permissions.permit(again)]);
    expect(both.map(why).sort()).toEqual(['approval_used', 'ok']);
  });

  it('covers nothing but the request it was given for', async () => {
    const r = rig();
    const again = await approved(r, send('other'));
    const { asker } = again;
    const others: Request[] = [
      { ...again, runs: { text: 'changed' } },
      { ...again, uses: [use('chat.send', { chat: 'far', text: 'hello' })] },
      { ...again, uses: [use('chat.stop', { chat: 'other' })] },
      { ...again, asker: { ...asker, restricted: true } },
      { ...again, asker: { ...asker, chatId: 'child' } },
      { ...again, asker: { ...asker, chatId: 'far', hostId: 'h2' } },
    ];
    for (const other of others) {
      expect(why(await r.permissions.permit(other))).toBe('approval_not_given');
    }
    expect(why(await r.permissions.permit(again))).toBe('ok');
  });

  it('counts for the same request after the one that asked has gone', async () => {
    const r = rig();
    await approved(r, send('other'));
    expect(why(await r.permissions.permit(send('other')))).toBe('ok');
    expect(why(await r.permissions.permit(send('other')))).toBe('approval_required');
  });

  it('is worth nothing once the app that gave it is signed out', async () => {
    const r = rig();
    const again = await approved(r, send('other'));
    r.apps.clear();
    expect(why(await r.permissions.permit(again))).toBe('approval_not_given');
  });

  it('is worth nothing before it is given, once denied, and after its hour', async () => {
    const r = rig();
    const { approvalId } = cardFrom(await r.permissions.permit(send('other')));
    const again = send('other', 'hello', as('me', { approvalId }));
    expect(why(await r.permissions.permit(again))).toBe('approval_not_given');
    r.answer(approvalId, 'deny');
    expect(why(await r.permissions.permit(again))).toBe('approval_denied');
    const late = await approved(r, send('far'));
    r.state.now += 60 * 60_000;
    expect(why(await r.permissions.permit(late))).toBe('approval_expired');
  });
});

describe('answering', () => {
  const mint = (): Request => ({
    ...as('me'),
    uses: [use('account.join-code', {})],
    runs: {},
    scopes: ['mint'],
  });

  it('counts only from an app a person drives', async () => {
    const r = rig();
    const { approvalId } = cardFrom(await r.permissions.permit(send('other')));
    const cli = { surfaceId: 'terminal', protocol: SENSITIVE_ACTIONS_PROTOCOL };
    expect(r.answer(approvalId, 'approve', cli)).toHaveProperty('refused');
    expect(r.answer(approvalId, 'deny', cli)).toHaveProperty('refused');
    expect(r.approvals.waiting(approvalId)).toBeDefined();
  });

  it('lets only an app that can make a credential approve one, and never always', async () => {
    const r = rig();
    r.apps.set(
      'tablet',
      surfaceCaller({ surfaceId: 'tablet', surfaceKind: 'screen', scopes: ['account'] }),
    );
    const { approvalId, card } = cardFrom(await r.permissions.permit(mint()));
    expect(card.canAlways).toBe(false);
    const tablet = { surfaceId: 'tablet', protocol: SENSITIVE_ACTIONS_PROTOCOL };
    expect(r.answer(approvalId, 'approve', tablet)).toHaveProperty('refused');
    expect(r.answer(approvalId, 'approve_with_session_allow')).toHaveProperty('refused');
    expect(r.allowances.list()).toEqual([]);
    expect(r.answer(approvalId)).toBe('pass');
    r.state.mode = 'always';
    expect(why(await r.permissions.permit(mint()))).toBe('ok');
    expect(why(await r.permissions.permit(mint()))).toBe('approval_required');
  });

  it('always allows the area the card named, for that chat', async () => {
    const r = rig();
    const { approvalId } = cardFrom(await r.permissions.permit(send('other')));
    r.answer(approvalId, 'approve_with_session_allow');
    expect(r.allowances.list()).toEqual([{ chatId: 'me', areas: ['other-chats'] }]);
    expect(why(await r.permissions.permit(send('far', 'anything')))).toBe('ok');
    const restricted = send('far', 'anything', as('me', { restricted: true }));
    expect(why(await r.permissions.permit(restricted))).toBe('approval_required');
  });

  it('reads "for this session" from an older app as once', async () => {
    const r = rig();
    const { approvalId } = cardFrom(await r.permissions.permit(send('other')));
    r.answer(approvalId, 'approve_with_session_allow', { surfaceId: 'phone', protocol: 23 });
    expect(r.allowances.list()).toEqual([]);
    expect(why(await r.permissions.permit(send('other')))).toBe('ok');
  });

  it('keeps the first of two answers, and cannot be answered with changes', async () => {
    const r = rig();
    const { approvalId } = cardFrom(await r.permissions.permit(send('other')));
    expect(r.answer(approvalId, 'approve_with_edits')).toHaveProperty('refused');
    r.answer(approvalId, 'deny');
    r.answer(approvalId, 'approve_with_session_allow');
    expect(r.allowances.list()).toEqual([]);
    expect(why(await r.permissions.permit(send('other', 'hello', as('me', { approvalId }))))).toBe(
      'approval_denied',
    );
  });

  it('leaves an ordinary approval alone', () => {
    expect(
      rig().answer('some-tool-call', 'approve_with_edits', { surfaceId: 'terminal', protocol: 20 }),
    ).toBe('pass');
  });
});

describe('outside content', () => {
  it('holds a chat to being asked when only the server knows its turn is restricted', async () => {
    const { permissions, state, restrictedTurns } = rig();
    state.mode = 'always';
    const turn = (restricted?: true) =>
      restrictedTurns.delivered({
        type: 'patch.send_to',
        sourceChatId: 'x',
        targetChatId: 'me',
        message: 'm',
        localId: 'l',
        requestId: 'r',
        revealTarget: false,
        ...(restricted ? { restricted } : {}),
      });
    turn(true);
    expect(why(await permissions.permit(send('other')))).toBe('approval_required');
    turn();
    expect(why(await permissions.permit(send('other')))).toBe('ok');
  });
});

describe('what a listing shows', () => {
  const shown = async (
    r: ReturnType<typeof rig>,
    chatId = 'me',
    hostId = 'h1',
    restricted?: true,
  ) => {
    const sees = await r.permissions.sees({ hostId, chatId, restricted });
    return Object.values(rows)
      .filter(sees)
      .map((c) => c.chatId);
  };

  it('is the lineage, and everything once nothing would be asked', async () => {
    const r = rig();
    expect(await shown(r)).toEqual(['me', 'child', 'helper']);
    expect(await shown(r, 'me', 'h2')).toEqual([]);
    expect(await shown(r, 'cli')).toHaveLength(6);
    r.allowances.allow('me', 'other-chats');
    expect(await shown(r)).toHaveLength(6);
    expect(await shown(r, 'me', 'h1', true)).toEqual(['me', 'child', 'helper']);
    r.state.mode = 'off';
    expect(await shown(r)).toEqual(['me', 'child', 'helper']);
  });
});

it('an answer is logged once with who gave it and to what, and nothing of what was asked', async () => {
  const r = rig();
  for (const decision of ['approve', 'deny'] as const) {
    const { approvalId } = cardFrom(
      await r.permissions.permit(send('other', `secret ${decision}`)),
    );
    r.answer(approvalId, decision);
    r.answer(approvalId, decision);
    expect(r.infos.splice(0)).toEqual([
      { approvalId, actions: ['chat.send'], chatId: 'me', surfaceId: 'phone', decision },
    ]);
  }
});

describe('a list of the whole account', () => {
  const list = (chatId: string, page: unknown, restricted?: true): Request => ({
    asker: { hostId: 'h1', chatId, restricted },
    uses: [use('chat.list', { what: 'chats' })],
    runs: page,
  });

  it('is asked about once a turn, whatever the page or the words', async () => {
    const r = rig();
    const { approvalId, card } = cardFrom(await r.permissions.permit(list('me', { page: 1 })));
    expect(card).toMatchObject({
      area: 'other-chats',
      title: 'See all your chats',
      canAlways: true,
    });
    r.answer(approvalId);
    for (const chat of ['me', 'helper']) {
      expect(await r.permissions.permit(list(chat, { page: 2 }))).toMatchObject({ ok: true });
    }
    expect(why(await r.permissions.permit(list('other', null)))).toBe('approval_required');
    const search: Request = { ...list('me', null), uses: [use('chat.list', { what: 'search' })] };
    expect(why(await r.permissions.permit(search))).toBe('approval_required');
    r.approvals.endLasting('me', { keepOpen: true });
    expect(why(await r.permissions.permit(list('me', null)))).toBe('approval_required');
  });

  it('offers no Always allow to a turn outside content started, and takes none for it', async () => {
    const r = rig();
    const { approvalId, card } = cardFrom(await r.permissions.permit(list('me', null, true)));
    expect(card.canAlways).toBe(false);
    r.answer(approvalId, 'approve_with_session_allow');
    expect(r.allowances.list()).toEqual([]);
    expect(why(await r.permissions.permit(list('me', null, true)))).not.toBe('ok');
  });
});

describe('an approval that lasts', () => {
  const onSite = (chatId: string, over: { site?: string; turn?: string } = {}): Request => ({
    asker: { hostId: 'h1', chatId, restricted: true },
    uses: [
      use('computer.browser-site', {
        computer: 'h1',
        site: 'https://a.example',
        turn: 't1',
        ...over,
      }),
    ],
    runs: null,
  });
  const given = async (r: ReturnType<typeof rig>, request = onSite('me')) => {
    const { approvalId, card } = cardFrom(await r.permissions.permit(request));
    r.answer(approvalId);
    return card;
  };

  it('covers the turn on that site, for the chat and its subagents, and nothing further, Always allow or not', async () => {
    for (const mode of ['ask', 'always'] as const) {
      const r = rig();
      r.state.mode = mode;
      r.allowances.allow('me', 'computers');
      const card = await given(r);
      expect(card.canAlways).toBe(false);
      expect(card.details.at(-1)).toMatchObject({
        label: 'Covers',
        value: 'Every use until this turn ends, for an hour at most',
      });
      for (const chat of ['me', 'helper', 'me']) {
        expect(await r.permissions.permit(onSite(chat))).toMatchObject({ ok: true });
      }
      for (const request of [
        onSite('me', { turn: 't2' }),
        onSite('me', { site: 'https://b.example' }),
        onSite('other'),
        onSite('child'),
      ]) {
        expect(why(await r.permissions.permit(request))).toBe('approval_required');
      }
    }
  });

  it('is worth nothing once the setting is off, and is asked for again once the app that gave it is signed out', async () => {
    const r = rig();
    await given(r);
    r.state.mode = 'off';
    expect(why(await r.permissions.permit(onSite('me')))).toBe('sensitive_off');
    r.state.mode = 'ask';
    r.apps.clear();
    expect(why(await r.permissions.permit(onSite('me')))).toBe('approval_required');
  });

  it('is used up by one request when something else is asked for with it', async () => {
    const r = rig();
    const both = onSite('me');
    both.uses.push(use('chat.change', { chat: 'other', change: 'c' }));
    const card = await given(r, both);
    expect(card.details.map((d) => d.label)).not.toContain('Covers');
    expect(await r.permissions.permit(both)).toMatchObject({ ok: true });
    expect(why(await r.permissions.permit(both))).toBe('approval_required');
  });
});
