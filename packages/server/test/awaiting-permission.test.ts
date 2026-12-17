// Blocked-on-the-user notifications (spec/09 § Waiting on you) — which blocks
// raise a notification, which are skipped, and what each one says.

import { describe, test, expect, beforeEach } from 'vitest';
import pino from 'pino';
import type { NotifyEvent, WireEvent } from '@patch/wire';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatState } from '../src/chat-state.js';
import { markAway, stateRig } from './helpers/chat-state-rig.js';
import { observe } from './helpers/observe.js';
import { AwaitingPermissionNotifier } from '../src/notifications/awaiting-permission.js';
import type { NotificationRouter, RouteOptions } from '../src/notifications/router.js';
import { withStatus } from './support/turn-facts.js';
import { createHostFacts } from './support/turn-facts.js';

const logger = pino({ level: 'silent' });

function spawned(chatId: string): WireEvent {
  return {
    type: 'chat.spawned',
    chatId,
    hostId: 'hetzner',
    folder: '/home/tom/projects/bed-planner',
    seq: 1,
    ts: 0,
  } as WireEvent;
}

function state(chatId: string, over: Partial<Record<string, unknown>> = {}): WireEvent {
  return withStatus({
    type: 'chat.state',
    chatId,
    hostId: 'hetzner',
    activity: 'idle',
    permissionMode: 'auto',
    folder: '/home/tom/projects/bed-planner',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    ...over,
  }) as WireEvent;
}

function permissionRequest(
  chatId: string,
  request: { tool: string; args?: unknown; description?: string },
): WireEvent {
  return {
    type: 'chat.permission_request',
    chatId,
    requestId: `req-${chatId}`,
    request: { args: {}, ...request },
    seq: 3,
    ts: 0,
  } as WireEvent;
}

/** The args an `AskUserQuestion` really carries (packages/web `askUserQuestion.ts`). */
function questionArgs(question: string): unknown {
  return {
    questions: [
      {
        header: 'Auth method',
        question,
        options: [
          { label: 'OAuth', description: '' },
          { label: 'API key', description: '' },
        ],
        multiSelect: false,
      },
    ],
  };
}

interface Routed {
  event: NotifyEvent;
  opts: RouteOptions;
}

describe('AwaitingPermissionNotifier', () => {
  let chats: ChatState;
  let routed: Routed[];
  let notifier: AwaitingPermissionNotifier;
  let failRouter: boolean;

  beforeEach(async () => {
    hostFacts = { current: createHostFacts() };
    chats = (await stateRig({ logger })).state;
    routed = [];
    failRouter = false;
    const router = {
      route: async (event: NotifyEvent, opts: RouteOptions = {}) => {
        routed.push({ event, opts });
        if (failRouter) throw new Error('router is down');
      },
    } as unknown as NotificationRouter;
    notifier = new AwaitingPermissionNotifier({ chats, router, logger });
  });

  let hostFacts = { current: createHostFacts() };
  async function feed(event: WireEvent): Promise<void> {
    const chatId = (event as { chatId?: string }).chatId;
    if (chatId !== undefined) await chats.open(chatId);
    for (const f of hostFacts.current(event)) notifier.observe(chats.gate(f));
  }

  async function seedRunning(chatId: string, over: Record<string, unknown> = {}): Promise<void> {
    await feed(spawned(chatId));
    await feed(state(chatId, { activity: 'running', ...over }));
  }

  /**
   * The host's real emit order for a block (chatRunner.ts
   * `ChatPermissions.raise`): the request frame, then the state frame.
   */
  async function blockOn(
    chatId: string,
    request: { tool: string; args?: unknown; description?: string },
    over: Record<string, unknown> = {},
  ): Promise<void> {
    await feed(permissionRequest(chatId, request));
    await feed(state(chatId, { activity: 'awaiting-permission', ...over }));
  }

  test('a chat blocking on a permission decision notifies desktop and push', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: rm -rf build' });
    expect(routed).toHaveLength(1);
    expect(routed.every((r) => r.event.chatId === 'c1')).toBe(true);
  });

  test('the notification names no channel and no routing options', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: rm -rf build' });
    expect(routed[0]?.event.channel).toBeUndefined();
    expect(routed[0]?.opts).toEqual({});
  });

  // --- What it says -------------------------------------------------------

  test('a tool approval names the chat and what is being approved', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await blockOn('c1', { tool: 'Bash', description: 'Run: rm -rf build' });
    expect(routed[0]?.event.message).toBe('bed planner needs permission: Run: rm -rf build');
  });

  test('a tool approval with no description names the tool', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await blockOn('c1', { tool: 'WebFetch' });
    expect(routed[0]?.event.message).toBe('bed planner needs permission: WebFetch');
  });

  test('an AskUserQuestion reads as the question itself, not as a tool approval', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await blockOn('c1', {
      tool: 'AskUserQuestion',
      args: questionArgs('Which bed should the beans go in?'),
    });
    expect(routed[0]?.event.message).toBe('bed planner asks: Which bed should the beans go in?');
  });

  // Every way the tool's args can fail to be the documented shape. None of them
  // may drop the notification — the user still needs to know they are blocked,
  // even when the question text cannot be read out.
  test.each([
    ['not an object', 'why?'],
    ['no questions array', { questions: 'why?' }],
    ['an empty questions array', { questions: [] }],
    ['a non-object question', { questions: ['why?'] }],
    ['a question with no text', { questions: [{ header: 'Beds' }] }],
    ['a question with empty text', { questions: [{ header: 'Beds', question: '' }] }],
  ])('an AskUserQuestion carrying %s still says a question is waiting', async (_label, args) => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await blockOn('c1', { tool: 'AskUserQuestion', args });
    expect(routed[0]?.event.message).toBe('bed planner has a question for you');
  });

  test('an unnamed chat falls back to its preview, then to a placeholder', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', preview: 'plan the veg beds' }));
    await blockOn('c1', { tool: 'WebFetch' });
    expect(routed[0]?.event.message).toBe('plan the veg beds needs permission: WebFetch');

    routed.length = 0;
    await seedRunning('c2');
    await blockOn('c2', { tool: 'WebFetch' });
    expect(routed[0]?.event.message).toBe('unnamed chat needs permission: WebFetch');
  });

  test('a block with nothing to say sends nothing, rather than a bare "waiting on you"', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed).toHaveLength(0);
  });

  test('a question left open when a turn ended is still described when the next turn blocks on it', async () => {
    await seedRunning('c1', { name: 'bed planner' });
    await feed(
      permissionRequest('c1', { tool: 'AskUserQuestion', args: questionArgs('OAuth or API key?') }),
    );
    // The turn ends with the question still open: the chat reads idle.
    await feed(state('c1', { activity: 'idle' }));
    // The user writes again; the open question holds the new turn.
    await feed(state('c1', { activity: 'running' }));
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed).toHaveLength(1);
    expect(routed[0]?.event.message).toBe('bed planner asks: OAuth or API key?');
  });

  // --- The edge -----------------------------------------------------------

  test('a repeated awaiting-permission state does not notify again', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' });
    expect(routed).toHaveLength(1);
    // The run loop re-asserts the state when the turn's iterator returns with
    // the request still outstanding.
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed).toHaveLength(1);
  });

  test('resolving the permission and running on again does not notify', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' });
    routed.length = 0;
    await feed(state('c1', { activity: 'running' }));
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toEqual([]);
  });

  test('a second question inside one turn notifies again', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' });
    await feed(state('c1', { activity: 'running' }));
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo bye' });
    expect(routed).toHaveLength(2);
    expect(routed[1]?.event.message).toBe('unnamed chat needs permission: Run: echo bye');
  });

  test('a chat already parked when the server starts does not re-ring', async () => {
    // No `running` frame was ever seen — this is a replay of held state after a
    // restart or reconnect, not a fresh question.
    await feed(spawned('c1'));
    await feed(permissionRequest('c1', { tool: 'Bash' }));
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed).toEqual([]);
  });

  test('a settled or errored turn is not a block', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    await seedRunning('c2');
    await feed(state('c2', { activity: 'errored' }));
    expect(routed).toEqual([]);
  });

  // --- Whose turn it was --------------------------------------------------

  // spec/09 § Waiting on you. The INVERSE of the chat-completion rule, and
  // deliberately so: a host-started run that stops to ask is exactly the run
  // nobody is watching, and it stays stopped until a human answers.
  test('a host-started turn blocking on the user DOES notify', async () => {
    await seedRunning('c1', { turnOrigin: 'machine' });
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' }, { turnOrigin: 'machine' });
    expect(routed).toHaveLength(1);
  });

  test('a user-started turn blocking on the user notifies too', async () => {
    await seedRunning('c1', { turnOrigin: 'user' });
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' }, { turnOrigin: 'user' });
    expect(routed).toHaveLength(1);
  });

  // --- Who is skipped -----------------------------------------------------

  test('the special threads are skipped — each already reaches the user', async () => {
    for (const chatId of Object.values(SPECIAL_THREAD_IDS)) {
      await seedRunning(chatId);
      await blockOn(chatId, { tool: 'Bash' });
    }
    expect(routed).toEqual([]);
  });

  test('deleted chats are skipped', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash' }, { status: 'deleted' });
    expect(routed).toEqual([]);
  });

  // A chat the mirror has never heard of is treated as an ordinary active chat
  // rather than skipped: being unknown to the registry is not a reason to leave
  // a blocked agent waiting.
  test('a chat missing from the registry still notifies', () => {
    notifier.observe(state('ghost', { activity: 'running' }));
    notifier.observe(permissionRequest('ghost', { tool: 'Bash' }));
    notifier.observe(state('ghost', { activity: 'awaiting-permission' }));
    expect(routed).toHaveLength(1);
    expect(routed[0]?.event.message).toBe('unnamed chat needs permission: Bash');
  });

  // dd6f113: a hidden job's chat spawns straight into Archived, and unarchives
  // itself the moment it blocks on the user. The host does that BEFORE
  // emitting the state frame, so the frame carrying this edge already says
  // `active` — the status filter must not eat the notification that commit
  // exists to make visible. This test is the guard on that ordering.
  test("a hidden job's archived chat notifies, because the block unarchived it first", async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', status: 'archived', turnOrigin: 'machine' }));
    await blockOn(
      'c1',
      { tool: 'AskUserQuestion', args: questionArgs('Ship it?') },
      { status: 'active' },
    );
    expect(routed).toHaveLength(1);
    expect(routed[0]?.event.message).toBe('unnamed chat asks: Ship it?');
  });

  // --- Robustness ---------------------------------------------------------

  test('a router that rejects does not make the notifier throw', async () => {
    failRouter = true;
    await seedRunning('c1');
    expect(() => blockOn('c1', { tool: 'Bash' })).not.toThrow();
    expect(routed).toHaveLength(1);
  });

  test('an answered request is not reused to describe a later block', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' });
    await feed(state('c1', { activity: 'running' }));
    await feed(state('c1', { activity: 'idle' }));
    routed.length = 0;
    // A new turn blocks with no request frame reaching the server.
    await feed(state('c1', { activity: 'running' }));
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed, 'the answered request is not reused, and nothing generic is sent').toHaveLength(
      0,
    );
  });

  // --- Notification actions (spec/09 § Notification actions) -------------

  test('a tool approval carries kind permission + the requestId', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'Bash', description: 'Run: echo hi' });
    expect(routed[0]?.event.actions).toEqual({ kind: 'permission', requestId: 'req-c1' });
  });

  test('an AskUserQuestion with <=3 single-select options carries them as actions', async () => {
    await seedRunning('c1');
    await blockOn('c1', {
      tool: 'AskUserQuestion',
      args: questionArgs('Which bed should the beans go in?'),
    });
    expect(routed[0]?.event.actions).toEqual({
      kind: 'question',
      requestId: 'req-c1',
      questionText: 'Which bed should the beans go in?',
      options: ['OAuth', 'API key'],
    });
  });

  test('a multi-select question omits options — the surface falls back to Reply', async () => {
    await seedRunning('c1');
    await blockOn('c1', {
      tool: 'AskUserQuestion',
      args: {
        questions: [
          {
            header: 'Toppings',
            question: 'Which toppings?',
            options: [{ label: 'Cheese', description: '' }],
            multiSelect: true,
          },
        ],
      },
    });
    expect(routed[0]?.event.actions).toEqual({
      kind: 'question',
      requestId: 'req-c1',
      questionText: 'Which toppings?',
    });
  });

  test('a question with more than 3 options omits options', async () => {
    await seedRunning('c1');
    await blockOn('c1', {
      tool: 'AskUserQuestion',
      args: {
        questions: [
          {
            header: 'Pick',
            question: 'Pick one',
            options: [
              { label: 'A', description: '' },
              { label: 'B', description: '' },
              { label: 'C', description: '' },
              { label: 'D', description: '' },
            ],
            multiSelect: false,
          },
        ],
      },
    });
    expect(routed[0]?.event.actions).toEqual({
      kind: 'question',
      requestId: 'req-c1',
      questionText: 'Pick one',
    });
  });

  test('a batch of more than one question omits options but keeps the first question text', async () => {
    await seedRunning('c1');
    await blockOn('c1', {
      tool: 'AskUserQuestion',
      args: {
        questions: [
          {
            header: 'A',
            question: 'First question?',
            options: [{ label: 'X', description: '' }],
            multiSelect: false,
          },
          {
            header: 'B',
            question: 'Second question?',
            options: [{ label: 'Y', description: '' }],
            multiSelect: false,
          },
        ],
      },
    });
    expect(routed[0]?.event.actions).toEqual({
      kind: 'question',
      requestId: 'req-c1',
      questionText: 'First question?',
    });
  });

  test('an AskUserQuestion whose args cannot even name the question carries no actions', async () => {
    await seedRunning('c1');
    await blockOn('c1', { tool: 'AskUserQuestion', args: { questions: [] } });
    expect(routed[0]?.event.actions).toBeUndefined();
  });

  test('a block with no correlated request carries no actions', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed[0]?.event.actions).toBeUndefined();
  });

  test('a blocking browser hand-off rings, saying what the user has to do', async () => {
    await seedRunning('c1', { name: 'bed planner' });
    await feed({
      type: 'patch.browser_handoff.state',
      chatId: 'c1',
      handoffId: 'h1',
      tabId: 't1',
      status: 'waiting',
      reason: 'Sign in to Google',
      startedAt: 0,
    } as WireEvent);
    await feed(state('c1', { activity: 'awaiting-permission' }));
    expect(routed).toHaveLength(1);
    expect(routed[0]?.event.message).toBe(
      'bed planner needs you in the browser: Sign in to Google',
    );
  });

  test('a shared browser view does not ring', async () => {
    await seedRunning('c1');
    await feed({
      type: 'patch.browser_handoff.state',
      chatId: 'c1',
      handoffId: 'h1',
      tabId: 't1',
      status: 'waiting',
      reason: 'Look at this',
      startedAt: 0,
      shared: true,
    } as WireEvent);
    await feed(state('c1', { activity: 'running' }));
    expect(routed).toEqual([]);
  });

  test('every chat that blocks is reported, not just the first', async () => {
    await seedRunning('c1');
    await seedRunning('c2');
    await blockOn('c1', { tool: 'Bash' });
    await blockOn('c2', { tool: 'Bash' });
    expect(routed.map((r) => r.event.chatId)).toEqual(['c1', 'c2']);
  });
});
