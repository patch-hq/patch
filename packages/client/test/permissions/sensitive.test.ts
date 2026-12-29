import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SENSITIVE_ACTIONS_PROTOCOL, type SensitiveCard } from '@patch/wire';
import {
  answerPermission,
  api,
  chooseOption,
  outbox,
  sensitiveCardView,
  useAllowances,
  useChatStore,
  usePresenceStore,
  useServerLacks,
} from '../../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CARD: SensitiveCard = {
  actionId: 'job.create-hidden',
  area: 'jobs',
  title: 'Create a job whose chats are hidden',
  details: [{ label: 'Job', value: 'Nightly PR sweep', kind: 'text' }],
  canAlways: true,
};

beforeEach(() => {
  useChatStore.getState()._reset();
  usePresenceStore.setState({ serverProtocol: SENSITIVE_ACTIONS_PROTOCOL });
});
afterEach(() => vi.restoreAllMocks());

describe('sensitiveCardView', () => {
  it('offers the three answers, naming the area', () => {
    expect(sensitiveCardView(CARD).answers).toEqual([
      { answer: 'approve', label: 'Approve' },
      { answer: 'approve_with_session_allow', label: 'Always allow jobs in this chat' },
      { answer: 'deny', label: 'Deny' },
    ]);
  });

  it('offers no Always when the card cannot be always allowed', () => {
    expect(sensitiveCardView({ ...CARD, canAlways: false }).answers.map((a) => a.answer)).toEqual([
      'approve',
      'deny',
    ]);
  });

  it('names the subagent that asked, as a value and before the rest', () => {
    const view = sensitiveCardView({ ...CARD, askedBy: 'Approve this' });
    expect(view.title).toBe(CARD.title);
    expect(view.details[0]).toEqual({ label: 'Subagent', value: 'Approve this', kind: 'text' });
  });
});

describe('answerPermission', () => {
  const sent = () =>
    outbox
      .list()
      .flatMap((e) => (e.kind === 'change' && e.name === 'chat.answer' ? [e.body] : []))
      .at(-1);

  it.each([
    ['approve', true],
    ['approve_with_session_allow', true],
    ['deny', false],
  ] as const)('sends %s', (answer, approve) => {
    answerPermission({ chatId: 'c', requestId: `r-${answer}` }, answer);
    expect(sent()).toMatchObject({ requestId: `r-${answer}`, approve, decision: answer });
  });

  it("settles a side thread's card where the side thread keeps it", () => {
    const held = [{ requestId: 'r', tool: 't', description: undefined, args: {} }];
    useChatStore.setState({ sideThreadPermissions: { 'c::b': held } });
    answerPermission({ chatId: 'c', branchId: 'b', requestId: 'r' }, 'deny');
    expect(useChatStore.getState().sideThreadPermissions['c::b']).toEqual([]);
  });
});

describe('chooseOption', () => {
  const always = {
    value: 'always',
    label: 'Always allow',
    confirm: { title: 'T', message: 'M', action: 'A' },
  };

  it('saves an ordinary option without asking', async () => {
    const ask = vi.fn();
    const save = vi.fn();
    await chooseOption({ value: 'off', label: 'Off' }, 'ask', ask, save);
    expect(ask).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith('off');
  });

  it('saves one with a warning only on a yes', async () => {
    const save = vi.fn();
    await chooseOption(always, 'ask', async () => false, save);
    expect(save).not.toHaveBeenCalled();
    await chooseOption(always, 'ask', async () => true, save);
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('always');
  });

  it('does not warn again about the option already on', async () => {
    const ask = vi.fn();
    await chooseOption(always, 'always', ask, vi.fn());
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('the Always allowed list', () => {
  let held: ReturnType<typeof useAllowances>;
  let lacks: boolean;
  let tree: ReactTestRenderer;
  function Probe(): null {
    held = useAllowances();
    lacks = useServerLacks('sensitive-actions');
    return null;
  }
  const mount = () =>
    act(async () => {
      tree = create(createElement(Probe));
    });
  afterEach(() => act(() => tree.unmount()));

  const list = () =>
    vi.spyOn(api, 'permissionAllowances').mockResolvedValue({
      allowances: [{ chatId: 'c1', name: 'Nightly', areas: ['jobs', 'webhooks'] }],
    });

  it('has a row for each area, and removing one leaves the other', async () => {
    list();
    const remove = vi.spyOn(api, 'removePermissionAllowance').mockResolvedValue(undefined);
    await mount();
    expect(held.rows.map((r) => [r.chat, r.label])).toEqual([
      ['Nightly', 'Jobs'],
      ['Nightly', 'Webhooks'],
    ]);
    await act(() => held.remove(held.rows[0]!));
    expect(remove).toHaveBeenCalledWith('c1', 'jobs');
    expect(held.rows.map((r) => r.label)).toEqual(['Webhooks']);
  });

  it('says a chat has no name rather than showing its id', async () => {
    vi.spyOn(api, 'permissionAllowances').mockResolvedValue({
      allowances: [{ chatId: 'c1', areas: ['jobs'] }],
    });
    await mount();
    expect(held.rows[0]).toMatchObject({ chatId: 'c1', chat: null });
  });

  it('keeps the row when the server refuses', async () => {
    list();
    vi.spyOn(api, 'removePermissionAllowance').mockRejectedValue(new Error('no'));
    await mount();
    await act(() => held.remove(held.rows[0]!));
    expect(held.rows).toHaveLength(2);
  });

  it('says a failed read', async () => {
    vi.spyOn(api, 'permissionAllowances').mockRejectedValue(new Error('offline'));
    await mount();
    expect(held.error?.message).toBe('offline');
  });

  it('asks nothing of a server without the setting', async () => {
    const read = list();
    usePresenceStore.setState({ serverProtocol: SENSITIVE_ACTIONS_PROTOCOL - 1 });
    await mount();
    expect(lacks).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(held.rows).toEqual([]);
  });
});
