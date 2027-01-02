// spec/14 § Requests, spec/15 § Decision cards — a request waiting for a person is one card in the dock above the
// composer, which denies it with the words typed; once settled it is a record in the transcript.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  byLabel,
  flush,
  byTestId,
  byType,
  findAllHost,
  findHost,
  hasText,
  queryHost,
  renderRN,
  update,
} from './testUtils/render';
import { seedSettings } from './testUtils/settingsFixtures';
import { resetOutbox } from './testUtils/outbox';
import { __clearAllMmkv } from './stubs/mmkv';
import { getWs } from '../src/api/ws';
import {
  dockEntries,
  openRequestOf,
  useChatStore,
  useCheckStore,
  useComposerDraftStore,
  useDeckStore,
  usePresenceStore,
  api as shared,
} from '@patch/client';
import { SCREEN_CONTROL_TOOL, type DecisionView, type WireEvent } from '@patch/wire';
import { PermissionItem } from '../src/components/chat/timeline/PermissionCards';
import { RequestCard } from '../src/components/chat/decisions/RequestCard';
import { routerMock } from './stubs/expo-router';

vi.mock('../src/api/rest', () => ({
  api: {
    settleDecision: vi.fn().mockResolvedValue({}),
    skills: vi.fn().mockResolvedValue({ skills: [] }),
    uploadAttachment: vi.fn(),
    chatLevels: vi.fn().mockResolvedValue({ groups: [] }),
  },
}));
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));

import { ComposerArea } from '../src/components/chat/ComposerArea';

type Response = Extract<WireEvent, { type: 'chat.permission_response' }>;

const LEVELS = [
  { level: 'chat', label: 'Let this chat control Patch', done: 'This chat can control Patch' },
  {
    level: 'all-agents',
    label: 'Let all agents control Patch',
    done: 'All agents can control Patch',
  },
];

/** A request arriving: the chat store has it, and the dock opens on it, as the shared stream does. */
const ask = (requestId: string, over: Record<string, unknown> = {}): void => {
  useChatStore.getState().applyEvent({
    type: 'chat.permission_request',
    chatId: 'c1',
    seq: 1,
    requestId,
    request: {
      tool: 'Bash',
      args: { command: 'rm -rf build' },
      access: {
        request: 'job.create',
        group: 'patch',
        title: 'Create a hidden job',
        details: [
          { label: 'Job', value: 'Nightly PR sweep', kind: 'text' },
          { label: 'Runs', value: 'Every day at 02:00', kind: 'text' },
        ],
      },
      levels: LEVELS,
      ...over,
    },
  } as never);
  useDeckStore.getState().arrived('c1', requestId, dockEntries('c1'), false);
};

let clock = 1_000;
let responses: Response[] = [];

const Dock = (): React.ReactElement => <ComposerArea chatId="c1" folder="/p" agents={[]} />;
const has = (r: ReturnType<typeof renderRN>, id: string): boolean =>
  queryHost(r.root, byTestId(id)) !== null;
const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  act(() => findHost(r.root, byTestId(id)).props.onPress());
const typeInto = (r: ReturnType<typeof renderRN>, text: string): void => {
  act(() => findHost(r.root, byType('TextInput')).props.onChangeText(text));
  update(r, <Dock />);
};
const placeholder = (r: ReturnType<typeof renderRN>): unknown =>
  findHost(r.root, byType('TextInput')).props.placeholder;
/** A request arrives open, and the card has been on screen long enough to take a press. */
const shown = (): ReturnType<typeof renderRN> => {
  const r = renderRN(<Dock />);
  clock += 1_000;
  return r;
};

beforeEach(() => {
  vi.clearAllMocks();
  seedSettings();
  // A server from before the device check: the answer needs no proof, which has its own tests.
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    serverProtocol: 1,
  });
  useCheckStore.setState({ answering: {}, join: null, notice: null, server: null });
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  useDeckStore.setState({ decks: {} });
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Chat',
      hostId: 'd1',
      folder: '/p',
      chatStatus: { state: 'waiting_for_user', since: 0 },
      permissionMode: 'auto',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  clock = 1_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  responses = [];
  vi.spyOn(getWs(), 'send').mockImplementation((event) => {
    if (event.type !== 'chat.permission_response') return undefined;
    responses.push(event);
    return undefined;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  resetOutbox();
});

describe('a request in the dock', () => {
  it('arrives open, drawn from the request, with Allow once, its levels and Deny', () => {
    ask('r1');
    const r = shown();
    expect(hasText(findHost(r.root, byTestId('request-title')), 'Create a hidden job')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('request-card')), 'Nightly PR sweep')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('request-lead')), 'Paused until you answer')).toBe(
      true,
    );
    expect(hasText(findHost(r.root, byTestId('request-allow')), 'Allow once')).toBe(true);
    expect(has(r, 'request-levels')).toBe(true);
    expect(placeholder(r)).toBe('Deny with a reason');
    expect(has(r, 'composer-actions-row')).toBe(false);
  });

  it('once only (Patch Voice): Allow once and Deny, no wider level, no way to Agent access settings', async () => {
    ask('r1', { access: undefined });
    const request = openRequestOf(
      useChatStore.getState().chats['c1']!.pendingPermissions[0]!,
      'c1',
    );
    expect(request.levels).toHaveLength(2);
    const item = { kind: 'request' as const, id: 'r1', request };
    const r = renderRN(
      <RequestCard chatId="c1" deckKey="c1" item={item} items={[item]} onceOnly deny={() => {}} />,
    );
    clock += 1_000;
    expect(has(r, 'request-allow')).toBe(true);
    expect(has(r, 'request-deny')).toBe(true);
    expect(has(r, 'request-levels')).toBe(false);
    expect(has(r, 'request-settings')).toBe(false);
    // On a call's screen no transcript is above it, so a question that waits as well does not cut its buttons off.
    ask('q1', { tool: 'AskUserQuestion', args: { questions: [] } });
    const style = findHost(r.root, byTestId('request-card')).props['style'];
    expect(style).not.toHaveProperty('maxHeight');
    press(r, 'request-allow');
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(responses[0]).not.toHaveProperty('level');
  });

  it('has no arrow where the request offers no wider level', () => {
    ask('r1', { levels: undefined });
    expect(has(shown(), 'request-levels')).toBe(false);
  });

  it('Allow once answers it once', async () => {
    ask('r1');
    const r = shown();
    press(r, 'request-allow');
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(responses[0]).toMatchObject({ requestId: 'r1', approve: true, decision: 'approve' });
    expect(responses[0]).not.toHaveProperty('level');
  });

  it('a wider level allows it at that level', async () => {
    ask('r1');
    const r = shown();
    press(r, 'request-levels');
    press(r, 'request-level-all-agents');
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(responses[0]).toMatchObject({ approve: true, level: 'all-agents' });
  });

  it('ignores a press that lands as the card takes another’s place', () => {
    ask('r1');
    const r = renderRN(<Dock />);
    press(r, 'request-allow');
    expect(responses).toHaveLength(0);
  });

  it('Deny with nothing typed denies with no reason, and the words typed are the reason', async () => {
    ask('r1');
    const r = shown();
    press(r, 'request-deny');
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(responses[0]).toMatchObject({ approve: false, decision: 'deny' });
    expect(responses[0]).not.toHaveProperty('reason');

    ask('r2');
    update(r, <Dock />);
    clock += 1_000;
    typeInto(r, 'Use the key in 1Password');
    act(() => findHost(r.root, byLabel('Send message')).props.onPress());
    await vi.waitFor(() => expect(responses).toHaveLength(2));
    expect(responses[1]).toMatchObject({
      requestId: 'r2',
      approve: false,
      reason: 'Use the key in 1Password',
    });
  });

  it('a folder to trust leaves the composer as the message box, and sending is not a deny', async () => {
    ask('r1', {
      access: { request: 'folder.trust', group: 'files', title: 'Trust this folder', details: [] },
      levels: undefined,
    });
    const r = shown();
    expect(placeholder(r)).not.toBe('Deny with a reason');
    typeInto(r, 'carry on without it');
    act(() => findHost(r.root, byLabel('Send message')).props.onPress());
    await flush();
    expect(responses).toHaveLength(0);
    update(r, <Dock />);
    expect(findHost(r.root, byType('TextInput')).props.value ?? '').toBe('');
  });

  it('a screen request says what the computer still needs', async () => {
    vi.spyOn(shared, 'computerUse').mockResolvedValue({
      hosts: [
        {
          hostId: 'd1',
          name: 'Laptop',
          screen: {
            mode: 'ask',
            reach: 'full',
            blocked: { label: 'Screen Recording', canOpenSettings: true },
          },
        },
      ],
    } as never);
    ask('r1', {
      tool: SCREEN_CONTROL_TOOL,
      args: {},
      description: 'Use the screen',
      access: { request: 'screen.use', group: 'screen', title: 'Use the screen', details: [] },
    });
    const r = shown();
    await flush();
    expect(hasText(findHost(r.root, byTestId('screen-needs')), 'Needs Screen Recording.')).toBe(
      true,
    );
  });

  it('several waiting: the position lists them, oldest first', () => {
    ask('r1');
    ask('r2', {
      access: { request: 'job.create', group: 'patch', title: 'Change a job', details: [] },
    });
    const r = shown();
    press(r, 'decision-position');
    const rows = findAllHost(r.root, byTestId('decision-jump-option'));
    expect(rows).toHaveLength(2);
    expect(hasText(rows[0]!, 'Create a hidden job')).toBe(true);
  });

  it('comes before a decision card', () => {
    useChatStore.getState().hydrate([
      {
        ...useChatStore.getState().chats['c1']!,
        decisions: [{ id: 'd', kind: 'yesno', title: 'Ship it?', createdAt: 1 } as DecisionView],
      },
    ]);
    ask('r1');
    const r = shown();
    expect(has(r, 'request-card')).toBe(true);
    expect(has(r, 'decision-card')).toBe(false);
  });

  it('opens Agent access from the head', () => {
    ask('r1');
    press(shown(), 'request-settings');
    expect(routerMock.push).toHaveBeenCalledWith('/settings/agent-access');
  });

  it('a question stays in the transcript, not the dock', () => {
    ask('q', {
      tool: 'AskUserQuestion',
      access: undefined,
      levels: undefined,
      args: { questions: [] },
    });
    const r = shown();
    expect(has(r, 'request-card')).toBe(false);
    expect(has(r, 'decision-fold-line')).toBe(false);
  });

  it('offline, a checked answer is not sent and the card says why', () => {
    ask('r1');
    const r = shown();
    useCheckStore.setState({ server: { required: true } as never });
    usePresenceStore.setState({ connection: 'disconnected', serverProtocol: 999 });
    press(r, 'request-allow');
    expect(useCheckStore.getState().answering['r1']).toBe('offline');
    update(r, <Dock />);
    expect(has(r, 'request-note')).toBe(true);
    expect(responses).toHaveLength(0);
  });
});

/** 14:02 on the day the test clock starts. */
const AT = 14 * 3_600_000 + 2 * 60_000;

describe('a settled request in the transcript', () => {
  beforeEach(() => {
    clock = AT + 1_000;
  });

  const settle = (requestId: string, response: Record<string, unknown>): void => {
    ask(requestId);
    useChatStore.getState().applyEvent({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId,
      approve: true,
      at: AT,
      ...response,
    } as never);
  };
  const entry = (requestId: string) =>
    useChatStore.getState().timelines['c1']!.find((e) => e.requestId === requestId)!;

  it('is a Permission record with how it ended and when, with Change for a wider level', () => {
    settle('r1', { decision: 'approve', level: 'all-agents' });
    const r = renderRN(<PermissionItem chatId="c1" entry={entry('r1')} />);
    const record = findHost(r.root, byTestId('decision-record'));
    expect(hasText(record, 'Permission')).toBe(true);
    expect(hasText(record, 'Create a hidden job')).toBe(true);
    expect(hasText(record, 'All agents can control Patch · 14:02')).toBe(true);
    act(() => findHost(r.root, byTestId('request-record-change')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/settings/agent-access');
  });

  it('offers Undo for a chat level on files, by the request that gave it', async () => {
    const undo = vi.spyOn(shared, 'undoChatLevel').mockResolvedValue({} as never);
    ask('r1', {
      access: { request: 'files.edit', group: 'files', title: 'Edit a file', details: [] },
    });
    useChatStore.getState().applyEvent({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'r1',
      approve: true,
      at: AT,
      decision: 'approve',
      level: 'chat',
    } as never);
    const r = renderRN(<PermissionItem chatId="c1" entry={entry('r1')} />);
    act(() => findHost(r.root, byTestId('request-record-undo')).props.onPress());
    expect(undo).toHaveBeenCalledWith('c1', 'files', 'r1');
  });

  it('says Denied, and the reason', () => {
    settle('r1', { approve: false, decision: 'deny', reason: 'Use the key in 1Password' });
    const r = renderRN(<PermissionItem chatId="c1" entry={entry('r1')} />);
    expect(hasText(findHost(r.root, byTestId('request-record-outcome')), 'Denied')).toBe(true);
    expect(
      hasText(findHost(r.root, byTestId('request-record-note')), 'Use the key in 1Password'),
    ).toBe(true);
  });

  it('is nothing while the request waits: the dock has it', () => {
    ask('r1');
    const r = renderRN(<PermissionItem chatId="c1" entry={entry('r1')} />);
    expect(queryHost(r.root, byTestId('decision-record'))).toBeNull();
  });
});
