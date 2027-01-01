import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SENSITIVE_ACTIONS_PROTOCOL, type SensitiveCard } from '@patch/wire';
import {
  answerPermission,
  api,
  chooseOption,
  outbox,
  sensitiveCardView,
  useChatStore,
  usePresenceStore,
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
