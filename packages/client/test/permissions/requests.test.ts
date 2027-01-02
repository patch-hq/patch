import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_PROTOCOL, type CheckChallenge, type CheckState } from '@patch/wire';
import type { AccessCard, LevelOffer } from '@patch/wire/access';
import {
  answerAway,
  answerRequest,
  cardShown,
  changeFrames,
  configureClient,
  dropHeldAnswer,
  openRequestOf,
  outbox,
  needsCheck,
  pressCounts,
  setAgentAccess,
  usePreferencesStore,
  requestRecord,
  setDeviceChecker,
  useCheckStore,
  useChatStore,
  usePresenceStore,
  type ChatEventEntry,
  type DeviceChecker,
  type OpenRequest,
  type PendingPermission,
} from '../../src/index.js';
import { platformBase } from '../memory.js';

const card: AccessCard = {
  request: 'job.create',
  group: 'patch',
  title: 'Create a hidden job',
  details: [{ label: 'Job', value: 'Nightly PR sweep', kind: 'text' }],
};
const levels: LevelOffer[] = [
  { level: 'chat', label: 'Let this chat control Patch', done: 'This chat can control Patch' },
  {
    level: 'all-agents',
    label: 'Let all agents control Patch',
    done: 'All agents can control Patch',
  },
];
const pending = (over: Partial<PendingPermission> = {}): PendingPermission => ({
  requestId: 'r1',
  tool: 'Patch',
  description: undefined,
  args: {},
  access: card,
  levels,
  ...over,
});
const patchReq = (id = 'r1'): OpenRequest => openRequestOf(pending({ requestId: id }), 'c1');
const bashReq = (): OpenRequest =>
  openRequestOf(
    pending({
      requestId: 'b1',
      tool: 'Bash',
      access: undefined,
      levels: undefined,
      args: { command: 'ls' },
    }),
    'c1',
  );

describe('openRequestOf', () => {
  it('takes title, details, buttons and levels from the request', () => {
    const r = patchReq();
    expect(r).toMatchObject({
      title: 'Create a hidden job',
      group: 'patch',
      buttons: { allow: 'Allow once', deny: 'Deny' },
      screen: false,
      folderTrust: false,
    });
    expect(r.details).toEqual(card.details);
    expect(r.levels).toEqual(levels);
  });

  it('puts the subagent first and uses the host’s own buttons', () => {
    const r = openRequestOf(
      pending({
        access: { ...card, askedBy: 'Reviewer', buttons: { yes: 'Start', no: 'Keep planning' } },
      }),
      'c1',
    );
    expect(r.details[0]).toEqual({ label: 'Subagent', value: 'Reviewer', kind: 'text' });
    expect(r.buttons).toEqual({ allow: 'Start', deny: 'Keep planning' });
  });

  it('draws an agent’s own tool from what it was given, unchecked, with no levels of its own', () => {
    const r = bashReq();
    expect(r).toMatchObject({ group: 'files', title: 'Bash', levels: [] });
    expect(r.details.some((d) => d.kind === 'command' && d.value === 'ls')).toBe(true);
  });

  it('marks the folder trust request, which the composer does not deny', () => {
    const r = openRequestOf(
      pending({ access: { ...card, request: 'folder.trust', group: 'files' }, levels: undefined }),
      'c1',
    );
    expect(r.folderTrust).toBe(true);
  });

  it('draws a card from a host below protocol 36 as an ordinary request', () => {
    const r = openRequestOf(
      pending({
        access: undefined,
        levels: undefined,
        sensitive: {
          actionId: 'a',
          area: 'account',
          title: 'Create a job',
          details: card.details,
          canAlways: false,
        },
      }),
      'c1',
    );
    expect(r).toMatchObject({ title: 'Create a job', levels: [] });
  });
});

describe('which answers the device check covers', () => {
  const screen = openRequestOf(
    pending({ tool: 'Screen', access: { ...card, group: 'screen' }, levels }),
    'c1',
  );
  it('covers an allow of a Patch request at any level, and never a deny', () => {
    expect(needsCheck(patchReq(), { allow: true })).toBe(true);
    expect(needsCheck(patchReq(), { allow: true, level: 'chat' })).toBe(true);
    expect(needsCheck(patchReq(), { allow: false })).toBe(false);
  });
  it('covers the host’s own tool only when it widens a computer’s setting', () => {
    expect(needsCheck(screen, { allow: true })).toBe(false);
    expect(needsCheck(screen, { allow: true, level: 'chat' })).toBe(false);
    expect(needsCheck(screen, { allow: true, level: 'all-agents' })).toBe(true);
    expect(needsCheck(bashReq(), { allow: true })).toBe(false);
  });
});

describe('a press on a card that has just taken another’s place', () => {
  it('counts only once the card has been shown for a moment', () => {
    expect(pressCounts('fresh')).toBe(false);
    cardShown('fresh', 1_000);
    expect(pressCounts('fresh', 1_100)).toBe(false);
    expect(pressCounts('fresh', 1_600)).toBe(true);
    cardShown('fresh', 9_000);
    expect(pressCounts('fresh', 9_001)).toBe(true);
  });
});

describe('answering', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let prove: ReturnType<typeof vi.fn>;
  const challenge = (): CheckChallenge => ({
    id: 'ch',
    message: 'patch-check 1',
    expiresAt: Date.now() + 60_000,
    webauthn: { challenge: 'x', userId: 'u', userName: 'n' },
  });
  const checkState = (required: boolean): CheckState => ({
    protocol: CHECK_PROTOCOL,
    required,
    setUp: false,
    broken: false,
    enrolled: true,
    devices: [],
    requests: [],
  });
  let required: boolean;
  const sent = () =>
    outbox
      .list()
      .flatMap((e) =>
        e.kind === 'change' && e.name === 'chat.answer' ? [e.body as { requestId: string }] : [],
      );
  const shown = (r: OpenRequest): OpenRequest => {
    cardShown(r.requestId, 0);
    return r;
  };

  beforeEach(() => {
    configureClient({ ...platformBase });
    changeFrames.takesChanges(true);
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    usePresenceStore.getState().setServerProtocol(CHECK_PROTOCOL);
    useCheckStore.setState({ server: null, requests: [], answering: {}, join: null, notice: null });
    useChatStore.getState()._reset();
    required = true;
    prove = vi.fn(async (c: CheckChallenge) => ({
      id: c.id,
      kind: 'p256' as const,
      signature: 's',
    }));
    const checker: DeviceChecker = { kind: 'p256', status: async () => 'ready', prove };
    setDeviceChecker(checker);
    fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      const body =
        path === '/api/check/state' ? checkState(required) : { required: true, ...challenge() };
      return new Response(JSON.stringify(body));
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    changeFrames.dropped();
    for (const e of outbox.list())
      outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
    setDeviceChecker(null);
    vi.unstubAllGlobals();
  });

  it('ignores a press on a card that is not yet counted', async () => {
    await answerRequest(patchReq('fresh2'), { allow: false });
    expect(sent()).toEqual([]);
  });

  it('sends a deny with the person’s words and leaves the card up until the host has it', async () => {
    await answerRequest(shown(patchReq()), { allow: false, reason: 'use 1Password' });
    expect(sent().at(-1)).toMatchObject({
      requestId: 'r1',
      approve: false,
      decision: 'deny',
      reason: 'use 1Password',
    });
    expect(useCheckStore.getState().answering['r1']).toBe('sent');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks an allow at a wider level, for that level, and sends the proof with it', async () => {
    await answerRequest(shown(patchReq()), { allow: true, level: 'all-agents' });
    const body = JSON.parse(
      String(fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/challenge'))![1].body),
    );
    expect(body).toEqual({
      for: 'answer',
      requestId: 'r1',
      decision: 'approve',
      level: 'all-agents',
    });
    expect(prove.mock.calls[0]![1]).toBe('Let all agents control Patch');
    expect(sent().at(-1)).toMatchObject({
      approve: true,
      decision: 'approve',
      level: 'all-agents',
      check: { id: 'ch' },
    });
  });

  it('names the request when it is allowed once', async () => {
    await answerRequest(shown(patchReq()), { allow: true });
    expect(prove.mock.calls[0]![1]).toBe('Create a hidden job');
    expect(sent().at(-1)).not.toHaveProperty('level');
  });

  it('stops at a check that is cancelled, and stays answerable', async () => {
    prove.mockResolvedValueOnce('cancelled');
    await answerRequest(shown(patchReq()), { allow: true });
    expect(sent()).toEqual([]);
    expect(useCheckStore.getState().answering['r1']).toBe('cancelled');
  });

  it('does not hold an allow that needs the check while offline', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    await answerRequest(shown(patchReq()), { allow: true });
    expect(sent()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useCheckStore.getState().answering['r1']).toBe('offline');
  });

  it('holds a deny offline like any change', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    await answerRequest(shown(patchReq()), { allow: false });
    expect(sent()).toHaveLength(1);
  });

  it('checks all agents on a screen request, and not Allow once', async () => {
    const screen = openRequestOf(
      pending({ requestId: 's1', tool: 'Screen', access: { ...card, group: 'screen' } }),
      'c1',
    );
    await answerRequest(shown(screen), { allow: true });
    expect(prove).not.toHaveBeenCalled();
    await answerRequest(shown({ ...screen, requestId: 's2' }), {
      allow: true,
      level: 'all-agents',
    });
    expect(prove).toHaveBeenCalledOnce();
  });

  it('holds an allow of the host’s own tool offline, unchecked', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    await answerRequest(shown(bashReq()), { allow: true, level: 'chat' });
    expect(sent().at(-1)).toMatchObject({ requestId: 'b1', approve: true, level: 'chat' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops an answer still held when the request was settled elsewhere', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    await answerRequest(shown(bashReq()), { allow: true });
    expect(sent()).toHaveLength(1);
    dropHeldAnswer('c1', 'b1');
    expect(sent()).toHaveLength(0);
    expect(useCheckStore.getState().answering['b1']).toBeUndefined();
  });

  it('lets a notification or a spoken yes answer only the host’s own tools', () => {
    useChatStore.setState({
      chats: {
        c1: {
          ...useChatStore.getState().chats['c1'],
          chatId: 'c1',
          pendingPermissions: [
            pending(),
            pending({ requestId: 'b1', tool: 'Bash', access: undefined, levels: undefined }),
          ],
        } as never,
      },
    });
    expect(answerAway('c1', 'r1', true)).toBe(false);
    expect(sent()).toEqual([]);
    expect(answerAway('c1', 'b1', true)).toBe(true);
    expect(answerAway('c1', 'r1', false)).toBe(true);
    expect(
      sent()
        .map((b) => b.requestId)
        .sort(),
    ).toEqual(['b1', 'r1']);
  });
});

describe('the record', () => {
  const settled = (over: Partial<ChatEventEntry>): ChatEventEntry =>
    ({
      key: 'pr1',
      seq: 2,
      rank: 2,
      kind: 'permission',
      requestId: 'r1',
      permissionAccess: card,
      permissionLevels: levels,
      permissionResolved: 'approve',
      permissionAt: 5,
      ...over,
    }) as ChatEventEntry;

  it('is nothing while the request waits', () => {
    expect(requestRecord(settled({ permissionResolved: undefined }))).toBeUndefined();
  });

  it('says allowed once, and a level in the request’s own words', () => {
    expect(requestRecord(settled({}))).toMatchObject({
      outcome: 'Allowed once',
      title: card.title,
      at: 5,
    });
    expect(requestRecord(settled({ permissionLevel: 'all-agents' }))).toMatchObject({
      outcome: 'All agents can control Patch',
      action: { kind: 'change', level: 'all-agents', group: 'patch' },
    });
  });

  it('offers Undo on a chat’s level only while the chat still has it', () => {
    const e = settled({ permissionLevel: 'chat' });
    expect(requestRecord(e)?.action).toBeUndefined();
    expect(requestRecord(e, ['patch'])?.action).toEqual({
      kind: 'undo',
      level: 'chat',
      group: 'patch',
    });
  });

  it('says a deny with its reason, and a stop or an end as not run', () => {
    expect(
      requestRecord(settled({ permissionResolved: 'deny', permissionReason: 'no' })),
    ).toMatchObject({
      outcome: 'Denied',
      note: 'no',
    });
    expect(
      requestRecord(
        settled({
          permissionResolved: 'deny',
          permissionEnded: 'withdrawn',
          permissionCause: 'stopped',
        }),
      ),
    ).toMatchObject({ outcome: 'Not run', note: 'You stopped the agent' });
    expect(
      requestRecord(
        settled({
          permissionResolved: 'deny',
          permissionEnded: 'withdrawn',
          permissionCause: 'ended',
        }),
      ),
    ).toMatchObject({ note: 'The agent ended' });
  });

  it('keeps a deny’s reason after a reload, from the line the host wrote', () => {
    const line = {
      requestId: 'r1',
      title: card.title,
      outcome: 'denied',
      ran: 'no',
      reason: 'wrong folder',
      body: '[Permission] denied',
    } as const;
    expect(
      requestRecord(settled({ permissionResolved: 'deny', permissionLine: line })),
    ).toMatchObject({
      outcome: 'Denied',
      note: 'wrong folder',
    });
  });

  it('offers Undo on the host’s own tools by the request that gave the level', () => {
    const files = settled({
      permissionAccess: { ...card, group: 'files' },
      permissionLevel: 'chat',
    });
    expect(requestRecord(files)?.action).toEqual({
      kind: 'undo',
      level: 'chat',
      group: 'files',
      requestId: 'r1',
    });
  });

  it('says an old request nobody answered was not run', () => {
    expect(
      requestRecord(settled({ permissionResolved: 'deny', permissionEnded: 'expired' })),
    ).toMatchObject({
      outcome: 'Not run',
      note: 'Nobody answered',
    });
  });

  it('carries what the agent was sent when it was answered after its call had gone', () => {
    const line = {
      requestId: 'r1',
      title: card.title,
      outcome: 'allowed',
      ran: 'yes',
      body: '[Permission] done',
    } as const;
    expect(requestRecord(settled({ permissionLine: line }))?.sent).toBe('[Permission] done');
  });
});

describe('Agent access settings', () => {
  const base = { patch: 'ask', accounts: 'ask', browser: 'allow', devices: 'allow' } as const;
  const update = vi.fn(async () => undefined);
  beforeEach(() => {
    update.mockClear();
    usePreferencesStore.setState({
      preferences: { agentAccess: base } as never,
      update: update as never,
    });
  });

  it('writes one row and keeps the others', async () => {
    expect(await setAgentAccess('browser', 'ask', async () => true)).toBe(true);
    expect(update).toHaveBeenCalledWith({ agentAccess: { ...base, browser: 'ask' } });
  });

  it('puts Allow on accounts to the person first, and a no writes nothing', async () => {
    const ask = vi.fn(async () => false);
    expect(await setAgentAccess('accounts', 'allow', ask)).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  });

  it('asks nothing to narrow it, or to leave it as it is', async () => {
    const ask = vi.fn(async () => true);
    await setAgentAccess('accounts', 'off', ask);
    await setAgentAccess('patch', 'ask', ask);
    expect(ask).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
  });
});
