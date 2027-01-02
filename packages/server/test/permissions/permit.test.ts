import { describe, expect, it } from 'vitest';
import type { ChatSummary, WireEvent } from '@patch/wire';
import type { Permission, Request } from '../../src/permissions/permit.js';
import { agentAccessFromSensitiveActions } from '@patch/wire/access';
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

const rig = (patch: 'off' | 'ask' | 'always' = 'ask') => permissionsRig((id) => rows[id], patch);
const send = (chat: string, text = 'hello', over: Partial<Request> = {}): Request => ({
  asker: { hostId: 'h1', chatId: 'me' },
  uses: [use('chat.send', { chat, text })],
  runs: { text },
  ...over,
});
const as = (chatId: string, over: object = {}) => ({ asker: { hostId: 'h1', chatId, ...over } });
const why = (p: Permission): string => (p.ok ? 'ok' : p.refusal.error);
const read = (chat: string, chatId = 'me', over: object = {}): Request => ({
  ...as(chatId, over),
  uses: [use('chat.read', { chat, what: 'recent' })],
  runs: {},
});
const outsideContentStartedTurn = (r: ReturnType<typeof rig>, chatId = 'me', jobId?: string) =>
  r.restrictedTurns.delivered({
    type: 'chat.input',
    chatId,
    source: { kind: 'job', jobId: jobId ?? 'job-1', mark: 'outside' },
  } as unknown as WireEvent);

describe('a chat a restricted chat messages', () => {
  it('is a run of the same job, so its requests count against that job and on down the line', () => {
    const r = permissionsRig(() => undefined);
    outsideContentStartedTurn(r, 'me', 'job-1');
    const message = (from: string, to: string) =>
      r.restrictedTurns.delivered({
        type: 'patch.send_to',
        sourceChatId: from,
        targetChatId: to,
        restricted: true,
      } as unknown as WireEvent);
    message('me', 'second');
    message('second', 'third');
    expect(r.restrictedTurns.jobOf('second')).toBe('job-1');
    expect(r.restrictedTurns.jobOf('third')).toBe('job-1');
  });
});

describe('the chat a card is shown on', () => {
  const nested: Record<string, ChatSummary> = {
    ...rows,
    deep: row('deep', { subagentOf: 'helper', name: 'Digger' }),
    ring: row('ring', { subagentOf: 'ring2' }),
    ring2: row('ring2', { subagentOf: 'ring' }),
  };
  const asking = (r: ReturnType<typeof rig>, chatId: string) =>
    r.permissions.permit(send('other', 'x', as(chatId)));

  it('is the one a person has open, past every subagent between, naming the one that asked; a level given there covers it', async () => {
    const r = permissionsRig((id) => nested[id]);
    const { approvalId, card } = cardFrom(await asking(r, 'deep'));
    expect(card.askedBy).toBe('Digger');
    expect(cardFrom(await asking(r, 'me')).card.askedBy).toBeUndefined();
    expect(r.approvals.waiting(approvalId)?.cardChatId).toBe('me');
    r.levels.give('me', 'patch', false);
    expect(await asking(r, 'deep')).toEqual({ ok: true });
  });

  it('is found even where the records go round in a ring', async () => {
    const r = permissionsRig((id) => nested[id]);
    expect(why(await asking(r, 'ring'))).toBe('approval_required');
  });
});

describe('who may ask, and what is asked about', () => {
  it('refuses a chat that is not on the computer that speaks for it, whatever the setting', async () => {
    const r = rig('always');
    expect(
      why(await r.permissions.permit({ ...send('other'), asker: { hostId: 'h2', chatId: 'me' } })),
    ).toBe('never_for_agents');
  });

  it('reaches its parent, children and subagents without asking, and nobody further', async () => {
    const r = rig();
    for (const chat of ['child', 'helper'])
      expect(await r.permissions.permit(send(chat))).toEqual({ ok: true });
    expect(why(await r.permissions.permit(send('grandchild')))).toBe('approval_required');
    expect(await r.permissions.permit(send('me', 'hi', as('child')))).toEqual({ ok: true });
  });

  it('a subagent only reads the chat it works for unasked', async () => {
    const r = rig();
    expect(await r.permissions.permit(read('me', 'helper'))).toEqual({ ok: true });
    expect(why(await r.permissions.permit(send('me', 'x', as('helper'))))).toBe(
      'approval_required',
    );
  });

  it('takes a chat it has no record of for nobody’s own', async () => {
    expect(why(await rig().permissions.permit(read('ghost')))).toBe('approval_required');
  });

  it('asks about its own chat where being its own is not reason enough', async () => {
    const r = rig();
    const wider = send('me', 'x', { lineage: 'not-enough' });
    expect(why(await r.permissions.permit(wider))).toBe('approval_required');
  });

  it('a turn outside content started asks as any other does, once the account lets it follow its settings', async () => {
    const r = rig('always');
    r.state.outsideContent = 'settings';
    const asked = () => r.permissions.permit(send('other', 'x', as('me', { restricted: true })));
    expect(why(await asked())).toBe('ok');
    r.state.access = agentAccessFromSensitiveActions('ask');
    expect(why(await asked())).toBe('approval_required');
    r.state.outsideContent = 'ask';
    r.state.access = agentAccessFromSensitiveActions('always');
    expect(why(await asked())).toBe('approval_required');
  });

  it('a restricted turn that runs or messages through a granted job stays restricted, unless the account lets it follow its settings', async () => {
    const r = rig('always');
    r.state.granted.add('job-1');
    outsideContentStartedTurn(r, 'me', 'job-1');
    expect(r.permissions.isRestricted({ hostId: 'h', chatId: 'me' })).toBe(true);
    expect(
      why(await r.permissions.permit(send('other', 'x', as('me', { restricted: true })))),
    ).toBe('approval_required');
    r.state.outsideContent = 'settings';
    expect(r.permissions.isRestricted({ hostId: 'h', chatId: 'me' })).toBe(false);
    expect(
      why(await r.permissions.permit(send('other', 'x', as('me', { restricted: true })))),
    ).toBe('ok');
  });

  it('a chat let do it on an ordinary turn still asks in one outside content started, and one let do it there does not', async () => {
    const r = rig();
    const marked = () => r.permissions.permit(send('other', 'x', as('me', { restricted: true })));
    r.levels.give('me', 'patch', false);
    expect(why(await r.permissions.permit(send('other')))).toBe('ok');
    const { approvalId } = cardFrom(await marked());
    await r.answers(
      { requestId: approvalId, decision: 'approve', level: 'chat' } as never,
      { surfaceId: 'phone' } as never,
    );
    expect(why(await marked())).toBe('ok');
    expect(why(await r.permissions.permit(send('other')))).toBe('ok');
  });

  it('offers this job only on a run that the job’s own grant would free', async () => {
    const r = rig('always');
    const offered = async () =>
      cardFrom(
        await r.permissions.permit(send('other', 'x', as('me', { restricted: true }))),
      ).levels.map((l) => l.level);
    outsideContentStartedTurn(r, 'me', 'job-1');
    expect(await offered()).toEqual(['chat', 'job']);
    const own = rig('always');
    own.restrictedTurns.delivered({
      type: 'chat.input',
      chatId: 'me',
      message: 'm',
      localId: 'l',
      source: { kind: 'job', jobId: 'job-1', mark: 'm', restricted: true },
    } as never);
    expect(
      cardFrom(
        await own.permissions.permit(send('other', 'x', as('me', { restricted: true }))),
      ).levels.map((l) => l.level),
    ).toEqual(['chat']);
  });

  it('refuses everything that is not its own work when Control Patch is Off, a level included', async () => {
    const r = rig('off');
    r.levels.give('me', 'patch', false);
    expect(why(await r.permissions.permit(send('other')))).toBe('sensitive_off');
    expect(await r.permissions.permit(send('child'))).toEqual({ ok: true });
  });

  it('asks about what is open to any chat only in a turn outside content started', async () => {
    const r = rig();
    const look: Request = {
      ...send('other'),
      uses: [use('computers.see', { what: 'The computers' })],
      freeInOrdinary: true,
    };
    expect(await r.permissions.permit(look)).toEqual({ ok: true });
    outsideContentStartedTurn(r);
    expect(why(await r.permissions.permit(look))).toBe('approval_required');
  });

  it('tells an older computer to update, but only where a person would be asked', async () => {
    const r = rig();
    r.state.protocol = 35;
    expect(await r.permissions.permit(send('child'))).toEqual({ ok: true });
    expect(why(await r.permissions.permit(send('other')))).toBe('host_too_old');
  });

  it('refuses what is too long to read on a card, and says which part', async () => {
    const r = rig();
    const many = Array.from({ length: 40 }, (_, i) => ({ path: `p${i}`, value: 'v' }));
    const p = await r.permissions.permit({
      ...as('me'),
      uses: [
        use('setting.change', { changes: many.slice(0, 12) }),
        ...many.map((m) => use('memory.change', { memory: m.path, change: 'x' })),
      ] as never,
      runs: {},
    });
    expect(why(p)).toBe('approval_too_long');
  });

  it('covers a request of two things only when both are allowed', async () => {
    const r = rig('always');
    const two: Request = {
      ...as('me'),
      uses: [
        use('chat.send', { chat: 'other', text: 'x' }),
        use('key.change', { key: 'k', change: 'Set it' }),
      ],
      runs: {},
    };
    expect(why(await r.permissions.permit(two))).toBe('approval_required');
  });
});

describe('outside content', () => {
  it('asks about everything but a read of its lineage, whatever is allowed, and still refuses when Off', async () => {
    const r = rig('always');
    outsideContentStartedTurn(r);
    expect(await r.permissions.permit(read('child'))).toEqual({ ok: true });
    expect(why(await r.permissions.permit(send('child')))).toBe('approval_required');
    expect(why(await r.permissions.permit(send('other')))).toBe('approval_required');
    r.state.access.patch = 'off';
    expect(why(await r.permissions.permit(send('other')))).toBe('sensitive_off');
  });

  it('may send what carries its mark to its lineage, and stop a chat it started, and only that', async () => {
    const r = rig();
    outsideContentStartedTurn(r);
    expect(await r.permissions.permit(send('child', 'x', { lineage: 'marked' }))).toEqual({
      ok: true,
    });
    expect(why(await r.permissions.permit(send('other', 'x', { lineage: 'marked' })))).toBe(
      'approval_required',
    );
    const stop: Request = { ...as('me'), uses: [use('chat.stop', { chat: 'child' })], runs: {} };
    expect(why(await r.permissions.permit(stop))).toBe('approval_required');
    r.permissions.startedRestricted('child');
    expect(await r.permissions.permit(stop)).toEqual({ ok: true });
  });

  it('is known by the server from what it handed the chat, not only by what the host says', async () => {
    const r = rig('always');
    expect(await r.permissions.permit(send('other'))).toEqual({ ok: true });
    outsideContentStartedTurn(r);
    expect(why(await r.permissions.permit(send('other')))).toBe('approval_required');
  });

  it('offers no level for all agents, and the job only when the group is Allow and the server knows the job', async () => {
    const r = rig('always');
    outsideContentStartedTurn(r, 'me', 'job-1');
    const { levels } = cardFrom(await r.permissions.permit(send('other')));
    expect(levels.map((l) => l.level)).toEqual(['chat', 'job']);
    const ask = rig('ask');
    outsideContentStartedTurn(ask, 'me', 'job-1');
    expect(
      cardFrom(await ask.permissions.permit(send('other'))).levels.map((l) => l.level),
    ).toEqual(['chat']);
    const said = rig('always');
    expect(
      cardFrom(
        await said.permissions.permit(send('other', 'x', as('me', { restricted: true }))),
      ).levels.map((l) => l.level),
    ).toEqual(['chat']);
  });

  it('counts waiting requests for the job however many chats it starts', async () => {
    const r = rig('always');
    for (let i = 0; i < 10; i++) {
      const id = `c${i}`;
      rows[id] = row(id);
      outsideContentStartedTurn(r, id, 'job-1');
      cardFrom(await r.permissions.permit({ ...send('other', `m${i}`, as(id)) }));
    }
    rows['c10'] = row('c10');
    outsideContentStartedTurn(r, 'c10', 'job-1');
    expect(why(await r.permissions.permit(send('other', 'm10', as('c10'))))).toBe(
      'approval_too_many',
    );
  });
});

describe('levels a card offers', () => {
  it('are the chat and all agents for Control Patch, and none where the request asks every time', async () => {
    const r = rig();
    expect(cardFrom(await r.permissions.permit(send('other'))).levels.map((l) => l.level)).toEqual([
      'chat',
      'all-agents',
    ]);
    const key: Request = {
      ...as('me'),
      uses: [use('access.change', { setting: 'patch', to: 'Allow' })],
      runs: {},
    };
    expect(cardFrom(await r.permissions.permit(key)).levels).toEqual([]);
    const accounts: Request = {
      ...as('me'),
      uses: [use('key.change', { key: 'k', change: 'Set it' })],
      runs: {},
    };
    expect(cardFrom(await r.permissions.permit(accounts)).levels).toEqual([]);
  });
});

describe('an approval', () => {
  const allowed = async (r: ReturnType<typeof rig>, req = send('other')) => {
    const { approvalId } = cardFrom(await r.permissions.permit(req));
    expect(await r.answer(approvalId)).toBe('pass');
    return approvalId;
  };

  it('runs once, as the person who gave it', async () => {
    const r = rig();
    const approvalId = await allowed(r);
    const again = { ...send('other'), asker: { hostId: 'h1', chatId: 'me', approvalId } };
    expect(await r.permissions.permit(again)).toEqual({ ok: true, approver: r.apps.get('phone') });
    expect(why(await r.permissions.permit(again))).toBe('approval_used');
  });

  it('is never spent by a request that does not name it, which is told the same question again', async () => {
    const r = rig();
    const approvalId = await allowed(r);
    const same = cardFrom(await r.permissions.permit(send('other')));
    expect(same.approvalId).toBe(approvalId);
    expect(r.approvals.waiting(approvalId)).toBeUndefined();
  });

  it('covers nothing but the request it was given for', async () => {
    const r = rig();
    const approvalId = await allowed(r);
    const other = {
      ...send('other', 'something else'),
      asker: { hostId: 'h1', chatId: 'me', approvalId },
    };
    expect(why(await r.permissions.permit(other))).toBe('approval_not_given');
  });

  it('is worth nothing before it is given, and once denied', async () => {
    const r = rig();
    const { approvalId } = cardFrom(await r.permissions.permit(send('other')));
    const named = { ...send('other'), asker: { hostId: 'h1', chatId: 'me', approvalId } };
    expect(why(await r.permissions.permit(named))).toBe('approval_not_given');
    await r.answer(approvalId, 'deny');
    expect(why(await r.permissions.permit(named))).toBe('approval_denied');
  });

  it('is refused, and said so, once the app that gave it is signed out', async () => {
    const r = rig();
    const approvalId = await allowed(r);
    r.apps.delete('phone');
    const named = { ...send('other'), asker: { hostId: 'h1', chatId: 'me', approvalId } };
    expect(why(await r.permissions.permit(named))).toBe('approval_signed_out');
  });

  it('is worth nothing once the setting is Off', async () => {
    const r = rig();
    const approvalId = await allowed(r);
    r.state.access.patch = 'off';
    const named = { ...send('other'), asker: { hostId: 'h1', chatId: 'me', approvalId } };
    expect(why(await r.permissions.permit(named))).toBe('sensitive_off');
  });

  it('that lasts covers the turn for the chat and its subagents, as one question', async () => {
    const r = rig();
    const list: Request = {
      ...as('me'),
      uses: [use('chats.see', { what: 'chats' })],
      runs: { page: 1 },
    };
    const { approvalId } = cardFrom(await r.permissions.permit(list));
    await r.answer(approvalId);
    const named = { ...list, runs: { page: 2 }, asker: { hostId: 'h1', chatId: 'me', approvalId } };
    expect(await r.permissions.permit(named)).toMatchObject({ ok: true });
    expect(await r.permissions.permit(named)).toMatchObject({ ok: true });
    expect(cardFrom(await r.permissions.permit({ ...list, runs: { page: 3 } })).approvalId).toBe(
      approvalId,
    );
  });
});

describe('answering', () => {
  const asked = async (r: ReturnType<typeof rig>, req = send('other')) =>
    cardFrom(await r.permissions.permit(req)).approvalId;

  it('counts only from an app a person drives', async () => {
    const r = rig();
    const id = await asked(r);
    expect(await r.answer(id, 'approve', { surfaceId: 'cli' })).toMatchObject({
      refused: expect.any(String),
    });
    r.apps.set('tablet', surfaceCaller({ surfaceId: 'tablet' }));
    expect(await r.answer(id, 'approve', { surfaceId: 'tablet' })).toBe('pass');
  });

  it('gives the chat the level it was offered and named, and no other', async () => {
    const r = rig();
    const id = await asked(r);
    expect(
      await r.answer(id, 'approve', { surfaceId: 'phone' }, undefined, false, 'job'),
    ).toMatchObject({ refused: expect.any(String) });
    expect(await r.answer(id, 'approve', { surfaceId: 'phone' }, undefined, false, 'chat')).toBe(
      'pass',
    );
    expect(r.levels.has('me', 'patch', false)).toBe(true);
    expect(await r.permissions.permit(send('other', 'again'))).toEqual({ ok: true });
  });

  it('all agents sets the group, and the job sets the job from the server’s own record', async () => {
    const r = rig('always');
    outsideContentStartedTurn(r, 'me', 'job-9');
    const id = await asked(r);
    await r.answer(id, 'approve', { surfaceId: 'phone' }, undefined, false, 'job');
    expect(r.effects.job).toHaveBeenCalledWith('job-9');
    const a = rig();
    const id2 = await asked(a);
    await a.answer(id2, 'approve', { surfaceId: 'phone' }, undefined, false, 'all-agents');
    expect(a.effects.allAgents).toHaveBeenCalledWith('patch');
  });

  it('reads "for this session" from an older app as once', async () => {
    const r = rig();
    const id = await asked(r);
    expect(await r.answer(id, 'approve_with_session_allow')).toBe('pass');
    expect(r.levels.has('me', 'patch', false)).toBe(false);
  });

  it('keeps the first of two answers, and cannot be answered with changes', async () => {
    const r = rig();
    const id = await asked(r);
    expect(await r.answer(id, 'approve_with_edits')).toMatchObject({ refused: expect.any(String) });
    await r.answer(id, 'deny');
    expect(r.approvals.waiting(id)).toBeUndefined();
  });

  it('leaves the host its own denial, and refuses a terminal’s allow for a request nobody here knows', async () => {
    const r = rig();
    expect(await r.answer('not-ours', 'deny')).toBe('pass');
    expect(await r.answer('not-ours', 'approve', { surfaceId: 'cli' })).toMatchObject({
      refused: expect.any(String),
    });
    expect(await r.answer('not-ours')).toBe('pass');
  });
});

describe('what a listing shows', () => {
  it('is the lineage, and everything once nothing would be asked', async () => {
    const r = rig();
    const lineage = await r.permissions.sees({ hostId: 'h1', chatId: 'me' });
    expect([rows['child'], rows['other']].map((c) => lineage(c!))).toEqual([true, false]);
    r.levels.give('me', 'patch', false);
    const all = await r.permissions.sees({ hostId: 'h1', chatId: 'me' });
    expect(all(rows['other']!)).toBe(true);
    outsideContentStartedTurn(r);
    const held = await r.permissions.sees({ hostId: 'h1', chatId: 'me' });
    expect(held(rows['other']!)).toBe(false);
  });
});
