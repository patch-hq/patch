// Chat-completion notifications (spec/09 § Chat completion) — which turns
// raise a notification, which are skipped, and what each channel is asked for.

import { describe, test, expect, beforeEach } from 'vitest';
import pino from 'pino';
import type { NotifyEvent, WireEvent } from '@patch/wire';
import type { Job } from '../src/jobs/types.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatState } from '../src/chat-state.js';
import { stateRig } from './helpers/chat-state-rig.js';
import { ChatCompletionNotifier } from '../src/notifications/chat-complete.js';
import type { NotificationRouter } from '../src/notifications/router.js';
import { goalSet } from './support/goal-set.js';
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
  return {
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
  } as WireEvent;
}

function stopped(chatId: string): WireEvent {
  return { type: 'chat.stopped', chatId, reason: 'user-stop' } as WireEvent;
}

interface Routed {
  event: NotifyEvent;
}

describe('ChatCompletionNotifier', () => {
  let chats: ChatState;
  let routed: Routed[];
  let notifier: ChatCompletionNotifier;
  let failRouter: boolean;
  /** chatId → jobId, as `jobs/chat-links.ts` records it on every job fire. */
  let links: Map<string, string>;
  /** jobId → stored job, as `JobStore` holds it. */
  let jobs: Map<string, Job>;
  let warnings: unknown[];
  /** spec/14 § Batch mode — chatIds the running batch currently holds. */
  let batchMembers: Set<string>;

  beforeEach(async () => {
    hostFacts = { current: createHostFacts('hetzner') };
    chats = (await stateRig({ logger })).state;
    routed = [];
    failRouter = false;
    links = new Map();
    jobs = new Map();
    warnings = [];
    batchMembers = new Set();
    const router = {
      route: async (event: NotifyEvent) => {
        routed.push({ event });
        if (failRouter) throw new Error('router is down');
      },
    } as unknown as NotificationRouter;
    notifier = new ChatCompletionNotifier({
      chats,
      router,
      logger: {
        info: logger.info.bind(logger),
        warn: (...args: unknown[]) => {
          warnings.push(args[0]);
        },
      },
      jobs: {
        jobIdForChat: (chatId) => links.get(chatId) ?? null,
        job: (jobId) => jobs.get(jobId) ?? null,
      },
      batch: { isSuppressedMember: (chatId) => batchMembers.has(chatId) },
    });
  });

  /** What production does: the gate puts the server's status on each frame, then every reader sees it. */
  let hostFacts = { current: createHostFacts('hetzner') };
  async function feed(event: WireEvent): Promise<void> {
    const chatId = (event as { chatId?: string }).chatId;
    if (chatId !== undefined) await chats.open(chatId);
    for (const f of hostFacts.current(event)) {
      const out = chats.gate(f);
      await chats.settled();
      await notifier.observe(out);
    }
  }

  async function seedRunning(chatId: string): Promise<void> {
    await feed(spawned(chatId));
    await feed(state(chatId, { activity: 'running' }));
  }

  test('a completed turn notifies once, leaving the channel to the router', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toHaveLength(1);
    expect(routed.every((r) => r.event.chatId === 'c1')).toBe(true);
  });

  // User: "shouldn't give finished notification when it's just processing the
  // next message in the queue, otherwise I look for no reason". The host holds
  // `running` across a queue drain (spec/04 § Message queueing), so the stream
  // this sees has no idle edge until the chat has actually finished.
  test('a chat still draining its queue does not ring the doorbell', async () => {
    await seedRunning('c1');
    // Turn 1 settles, turn 2 is dequeued and started — one continuous `running`.
    await feed(state('c1', { activity: 'running' }));
    expect(routed).toEqual([]);

    // Turn 2 settles with the queue empty. NOW the chat has finished.
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toHaveLength(1);
  });

  // User: "sending a completion notification when a turn is ended via
  // interruption of a new message instead of actually getting to the end".
  // Sending a second message while a turn runs queues it, and the promote (the
  // up-arrow, or the head-of-queue auto-interrupt) STOPS the running turn so it
  // can start. That is the host's aborted branch, and it used to settle the
  // chat to `idle` unconditionally — a running -> idle edge this notifier could
  // not tell from a real finish, so it rang the doorbell for a chat that went
  // straight back to `running`. The host now holds `running` across the whole
  // interrupted drain (spec/04 § Activity across a drain), and `chat.stopped`
  // is not a `chat.state` frame, so it must not disturb the tracked activity
  // either.
  test('an interrupted drain rings once at its end, not at the interruption', async () => {
    await seedRunning('c1');
    // The promote: the interrupted turn is announced stopped, the promoted turn
    // is announced running. No idle in between.
    await feed(stopped('c1'));
    await feed(state('c1', { activity: 'running' }));
    expect(routed).toEqual([]);

    // The promoted turn settles with the queue empty. NOW the chat has finished.
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toHaveLength(1);
  });

  // User: "stop a chat shouldnt give finished notification". A bare stop — the
  // stop button, `patch stop`, the `patch_stop` tool — aborts the turn with
  // nothing queued behind it, so the host settles the chat straight to `idle`
  // and that edge is shaped exactly like a real finish. What tells them apart is
  // `stoppedBy` on the settling frame itself (spec/09 § A turn the user
  // stopped); the `chat.stopped` event cannot, because on this path the host
  // emits it AFTER the idle frame, from a different awaiter of the same run.
  // User: "patch turn interrupted when host restarts triggers notifications for
  // 'finished' incorrectly". The server resolves an in-flight chat to `errored`
  // when the host link drops, but that frame never passes through `observe`, so
  // the notifier still held `running`; the restarted host's hydrate then
  // settled the interrupted turn to `idle` and that looked like a real finish.
  describe('a turn cut off by the host link dropping', () => {
    test('the idle that follows the reconnect does not ring', async () => {
      await seedRunning('c1');
      notifier.hostLinkLost('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toEqual([]);
    });

    test('the resumed turn still rings when it really finishes', async () => {
      await seedRunning('c1');
      notifier.hostLinkLost('c1');
      await feed(state('c1', { activity: 'idle' }));
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });
  });

  describe('a turn the user stopped', () => {
    test('a stopped turn settling does not ring the doorbell', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', stoppedBy: 'user' }));
      await feed(stopped('c1'));
      expect(routed).toEqual([]);
    });

    test('a turn that carried on after an expired question does not ring', async () => {
      await seedRunning('c1');
      await feed({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'r1',
        approve: false,
        decision: 'deny',
        by: 'expiry',
      } as WireEvent);
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toEqual([]);
    });

    test('the silence after an expiry covers one turn, the next rings', async () => {
      await seedRunning('c1');
      await feed({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'r1',
        approve: false,
        decision: 'deny',
        by: 'expiry',
      } as WireEvent);
      await feed(state('c1', { activity: 'idle' }));
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    // The silence belongs to the turn that carried on unanswered. If that turn
    // fails instead of finishing, the next turn the user sends must still ring.
    test('an expiry whose turn then fails does not mute the next turn', async () => {
      await seedRunning('c1');
      await feed({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'r1',
        approve: false,
        decision: 'deny',
        by: 'expiry',
      } as WireEvent);
      await feed(
        state('c1', { activity: 'errored', lastError: { code: 'sdk_error', message: 'boom' } }),
      );
      routed.length = 0;
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    test('a turn that really finished still rings it', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    // The suppression belongs to the stopped TURN, not to the chat: silencing
    // the chat would leave it mute for good.
    test('a fresh turn after a stop rings when it completes', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', stoppedBy: 'user' }));
      await feed(stopped('c1'));
      expect(routed).toEqual([]);

      // the user types again. The host clears the flag as the turn goes running.
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    // A promote stops the in-flight turn precisely so a queued one can start,
    // and the chat holds `running` throughout — so the stop arrives BEFORE the
    // only idle edge in the sequence, and that edge belongs to a turn that
    // genuinely finished. An implementation that remembered `chat.stopped` and
    // spent it on the next idle would swallow this one.
    test('a promoted turn that completes after a stop still rings', async () => {
      await seedRunning('c1');
      await feed(stopped('c1'));
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    // No fallback to silence: a host whose host predates the field says
    // nothing about stopping, and a chat there keeps the behaviour it had
    // rather than losing notifications for turns that really did complete.
    test('a host too old to send stoppedBy still notifies', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });
  });

  test('the notification names no channel and no routing options', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    expect(routed[0]?.event.channel).toBeUndefined();
  });

  test('the message names the chat and carries its status summary', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await feed(state('c1', { activity: 'idle', statusSummary: 'planted the beds' }));
    expect(routed[0]?.event.message).toBe('bed planner finished: planted the beds');
  });

  test('a chat with no summary yet still names itself', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', name: 'bed planner' }));
    await feed(state('c1', { activity: 'idle' }));
    expect(routed[0]?.event.message).toBe('bed planner finished');
  });

  // spec/09 § What the message says. User: "patch notify needs to take specific
  // text from the agent and use it. not just the starting message". The chat's
  // own closing words are what the turn actually produced; `statusSummary` is a
  // model's after-the-fact reading of the transcript, and it arrives on a LATER
  // frame than this one, so in practice the doorbell used to carry neither.
  describe("the turn's own closing text (spec/09 § What the message says)", () => {
    test('the settling frame’s turnSummary becomes the trailing text', async () => {
      await feed(spawned('c1'));
      await feed(state('c1', { activity: 'running', name: 'bed planner' }));
      await feed(
        state('c1', { activity: 'idle', turnSummary: 'Dug over the top bed and sowed rocket.' }),
      );
      expect(routed[0]?.event.message).toBe(
        'bed planner finished: Dug over the top bed and sowed rocket.',
      );
    });

    test('turnSummary beats a status summary the chat already carries', async () => {
      await feed(spawned('c1'));
      await feed(state('c1', { activity: 'running', name: 'bed planner' }));
      await feed(
        state('c1', {
          activity: 'idle',
          statusSummary: 'planted the beds',
          turnSummary: 'Dug over the top bed and sowed rocket.',
        }),
      );
      expect(routed[0]?.event.message).toBe(
        'bed planner finished: Dug over the top bed and sowed rocket.',
      );
    });

    // The statusSummary from an EARLIER turn is already on the registry row
    // when this turn settles, so the precedence has to be read per frame and
    // not per chat.
    test('turnSummary on the frame beats a statusSummary left on the registry row', async () => {
      await feed(spawned('c1'));
      await feed(state('c1', { activity: 'running', name: 'bed planner' }));
      await feed(state('c1', { activity: 'idle', statusSummary: 'planted the beds' }));
      expect(routed[0]?.event.message).toBe('bed planner finished: planted the beds');

      routed.length = 0;
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle', turnSummary: 'Weeded the path.' }));
      expect(routed[0]?.event.message).toBe('bed planner finished: Weeded the path.');
    });

    // NO FALLBACK is being added: a host too old to send the field leaves the
    // message exactly as it is today.
    test('a frame carrying neither reads exactly as it did before', async () => {
      await feed(spawned('c1'));
      await feed(state('c1', { activity: 'running', name: 'bed planner' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed[0]?.event.message).toBe('bed planner finished');
    });

    // An empty/whitespace closing text is the host's `null` in another guise
    // (a turn that ended on a tool call) and must not produce a dangling colon.
    test('an empty turnSummary is not a summary', async () => {
      await feed(spawned('c1'));
      await feed(state('c1', { activity: 'running', name: 'bed planner' }));
      await feed(state('c1', { activity: 'idle', turnSummary: null }));
      expect(routed[0]?.event.message).toBe('bed planner finished');
    });

    // Having something to say is not a reason to say it: every suppression rule
    // still wins over a turnSummary.
    test('a suppressed turn stays silent however good its closing text is', async () => {
      const text = { turnSummary: 'Dug over the top bed and sowed rocket.' };

      await seedRunning('machine');
      await feed(state('machine', { activity: 'idle', turnOrigin: 'machine', ...text }));

      await seedRunning('stopped');
      await feed(state('stopped', { activity: 'idle', stoppedBy: 'user', ...text }));

      await seedRunning('archived');
      await feed(state('archived', { activity: 'idle', status: 'archived', ...text }));

      expect(routed).toEqual([]);
    });
  });

  test('an unnamed chat falls back to its preview, then to a placeholder', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'running', preview: 'plan the veg beds' }));
    await feed(state('c1', { activity: 'idle' }));
    expect(routed[0]?.event.message).toBe('plan the veg beds finished');

    routed.length = 0;
    await seedRunning('c2');
    await feed(state('c2', { activity: 'idle' }));
    expect(routed[0]?.event.message).toBe('unnamed chat finished');
  });

  test('the idle a chat spawns in is not a completed turn', async () => {
    await feed(spawned('c1'));
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toEqual([]);
  });

  test('a repeated idle state does not notify again', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toHaveLength(1);
    // The async status summary arrives on a later idle → idle frame.
    await feed(state('c1', { activity: 'idle', statusSummary: 'done' }));
    expect(routed).toHaveLength(1);
  });

  test('a turn that ends in a permission prompt or an error is not a completion', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'awaiting-permission' }));
    await seedRunning('c2');
    await feed(state('c2', { activity: 'errored' }));
    // The error rings as a failure (§ A turn that failed), never as "finished".
    expect(routed.map((r) => r.event.message)).toEqual(['unnamed chat failed: failed']);
  });

  test('the special threads are skipped — each already reaches the user', async () => {
    for (const chatId of Object.values(SPECIAL_THREAD_IDS)) {
      await feed(spawned(chatId));
      await feed(state(chatId, { activity: 'running' }));
      await feed(state(chatId, { activity: 'idle' }));
    }
    expect(routed).toEqual([]);
  });

  test('archived and deleted chats are skipped', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle', status: 'archived' }));
    await seedRunning('c2');
    await feed(state('c2', { activity: 'idle', status: 'deleted' }));
    expect(routed).toEqual([]);
  });

  // spec/09 § Whose turn it was — only a turn the user started rings the
  // doorbell. These are the loops the user flagged: a watcher that wakes itself
  // every few minutes must not push on every tick.
  test('a host-started turn settling is silent', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle', turnOrigin: 'machine' }));
    expect(routed).toEqual([]);
  });

  test('an explicit user turn notifies', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle', turnOrigin: 'user' }));
    expect(routed).toHaveLength(1);
  });

  test('a host too old to send turnOrigin still notifies', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toHaveLength(1);
  });

  // Origin is a property of the TURN, not of the chat: a chat that has been
  // looping silently all day must still notify the moment the user types into it.
  test('a user turn in a chat that has been looping silently still notifies', async () => {
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle', turnOrigin: 'machine' }));
    expect(routed).toEqual([]);
    await feed(state('c1', { activity: 'running', turnOrigin: 'user' }));
    await feed(state('c1', { activity: 'idle', turnOrigin: 'user' }));
    expect(routed).toHaveLength(1);
  });

  // spec/08 § Action — `notifyOnComplete`. A job's fire is a `user` turn, so
  // every job's chat reaches this notifier; the option is the per-job opt-out,
  // and it is DEFAULT-ON, so absent means notify.
  describe('a job that has turned its doorbell off (spec/08 § Action)', () => {
    function job(over: Partial<Job['action']> = {}): Job {
      return {
        id: 'j1',
        name: 'five-minute tick',
        enabled: true,
        trigger: { type: 'cron', expression: '*/5 * * * *' },
        action: { type: 'spawn', hostId: 'hetzner', folder: '/work', prompt: 'go', ...over },
      } as Job;
    }

    function linkTo(chatId: string, stored: Job): void {
      links.set(chatId, stored.id);
      jobs.set(stored.id, stored);
    }

    test('notifyOnComplete: false silences the chats that job created', async () => {
      linkTo('c1', job({ notifyOnComplete: false }));
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toEqual([]);
    });

    test('a job that never set it notifies, exactly as it did before the field', async () => {
      linkTo('c1', job());
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    test('an explicit notifyOnComplete: true notifies — it means the same as absent', async () => {
      linkTo('c1', job({ notifyOnComplete: true }));
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    test('a continue action carries the flag too', async () => {
      const stored = {
        ...job(),
        action: {
          type: 'continue',
          hostId: 'hetzner',
          folder: '/work',
          prompt: 'go',
          notifyOnComplete: false,
        },
      } as Job;
      linkTo('jobchat-j1', stored);
      await seedRunning('jobchat-j1');
      await feed(state('jobchat-j1', { activity: 'idle' }));
      expect(routed).toEqual([]);
    });

    // The whole gate hangs off the chatId → jobId link, so a chat nobody's job
    // created must not be able to reach it.
    test('a chat no job created is untouched, even while a silenced job exists', async () => {
      linkTo('c1', job({ notifyOnComplete: false }));
      await seedRunning('c2');
      await feed(state('c2', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    // Suppression follows the CHAT, not the turn. Nothing on the wire tells a
    // fire's turn apart from a person typing into the same chat, so a user turn
    // in a silenced job's chat is silent too — deliberate, and the reason the
    // label names the job rather than the run.
    test("a user turn typed into a silenced job's chat is silent too", async () => {
      linkTo('c1', job({ notifyOnComplete: false }));
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user' }));
      expect(routed).toEqual([]);
    });

    // The machine-origin rule is checked FIRST and is unconditional, so the
    // option never has to re-state it: a job whose chat self-wakes was already
    // silent on that edge with the option left on.
    test('the machine-origin rule still stands on a job chat with the option ON', async () => {
      linkTo('c1', job());
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine' }));
      expect(routed).toEqual([]);
      // ...and the job's own fire, which is a `user` turn, still rings.
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    // NO FALLBACK. A link pointing at a job that is gone cannot be read as a
    // request for silence — the quiet state is the one the user has to have
    // asked for — so it notifies AND says so in the log.
    test('a link whose job has been deleted notifies, and warns', async () => {
      links.set('c1', 'j-gone');
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
      expect(warnings).toEqual([{ chatId: 'c1', jobId: 'j-gone' }]);
    });

    // `message` and `script` actions carry no such field at all, so the read
    // must come out as "notify" rather than throwing or refusing.
    test('a job whose action cannot carry the flag notifies', async () => {
      const stored = {
        ...job(),
        action: { type: 'message', chatId: 'c1', prompt: 'go' },
      } as Job;
      linkTo('c1', stored);
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
      expect(warnings).toEqual([]);
    });

    // A caller with no jobs subsystem at all (a test injecting a bare
    // registry) must behave exactly as it did before the gate existed.
    test('a notifier wired with no job gate notifies every chat', async () => {
      const bare = new ChatCompletionNotifier({
        chats,
        router: {
          route: async (event: NotifyEvent) => {
            routed.push({ event });
          },
        } as unknown as NotificationRouter,
        logger,
      });
      links.set('c1', 'j1');
      jobs.set('j1', job({ notifyOnComplete: false }));
      const feedBare = async (event: WireEvent): Promise<void> => {
        await chats.open('c1');
        for (const f of hostFacts.current(event)) {
          const out = chats.gate(f);
          await chats.settled();
          bare.observe(out);
        }
      };
      await feedBare(spawned('c1'));
      await feedBare(state('c1', { activity: 'running' }));
      await feedBare(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });
  });

  test('a router that rejects does not make the notifier throw', async () => {
    failRouter = true;
    await seedRunning('c1');
    await feed(state('c1', { activity: 'idle' }));
    expect(routed).toHaveLength(1);
  });

  test('every chat that finishes is reported, not just the first', async () => {
    await seedRunning('c1');
    await seedRunning('c2');
    await feed(state('c1', { activity: 'idle' }));
    await feed(state('c2', { activity: 'idle' }));
    expect(routed.map((r) => r.event.chatId)).toEqual(['c1', 'c2']);
  });

  describe('a turn that failed (spec/09 § A turn that failed)', () => {
    const err = (message: string, code = 'sdk_error') => ({ code, message, at: 0 });

    function messages(): string[] {
      return routed.map((r) => r.event.message);
    }

    test('a final failure notifies with the error', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'errored', lastError: err('API Error: 500 Internal') }));
      expect(routed).toHaveLength(1);
      expect(messages()[0]).toMatch(/ failed: API Error: 500 Internal$/);
    });

    test('the server-invented link-lost error is not a failure', async () => {
      await seedRunning('c1');
      await feed(
        state('c1', {
          activity: 'errored',
          lastError: err('host link lost', 'daemon_unavailable'),
        }),
      );
      expect(routed).toHaveLength(0);
    });

    test('a machine turn failing is silent', async () => {
      await seedRunning('c1');
      await feed(
        state('c1', { activity: 'errored', turnOrigin: 'machine', lastError: err('boom') }),
      );
      expect(routed).toHaveLength(0);
    });

    test('a pre-flight failure from idle notifies', async () => {
      await feed(spawned('c1'));
      await feed(state('c1', { activity: 'idle' }));
      await feed(state('c1', { activity: 'errored', lastError: err('folder is gone') }));
      expect(routed).toHaveLength(1);
    });

    test('a re-sent errored frame does not ring again', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'errored', lastError: err('boom') }));
      await feed(state('c1', { activity: 'errored', lastError: err('boom') }));
      expect(routed).toHaveLength(1);
    });

    test('a failure that persists the errored status still notifies', async () => {
      await seedRunning('c1');
      await feed(
        state('c1', {
          activity: 'errored',
          status: 'errored',
          lastError: err('session gone', 'claude_session_invalid'),
        }),
      );
      expect(routed).toHaveLength(1);
    });

    test('archived and hidden chats are skipped', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'errored', status: 'archived', lastError: err('boom') }));
      await seedRunning('c2');
      await feed(state('c2', { activity: 'errored', hidden: true, lastError: err('boom') }));
      expect(routed).toHaveLength(0);
    });

    test('a long error is cut to one line', async () => {
      await seedRunning('c1');
      await feed(
        state('c1', { activity: 'errored', lastError: err(`line one\n${'x'.repeat(400)}`) }),
      );
      const reason = messages()[0]!.split(' failed: ')[1]!;
      expect(reason).not.toContain('\n');
      expect(reason.length).toBe(200);
      expect(reason.endsWith('…')).toBe(true);
    });

    test('a long error is cut between characters, never through an emoji', async () => {
      await seedRunning('c1');
      await feed(
        state('c1', {
          activity: 'errored',
          lastError: err(`${'x'.repeat(198)}😀${'y'.repeat(50)}`),
        }),
      );
      const reason = messages()[0]!.split(' failed: ')[1]!;
      expect(reason).toBe(`${'x'.repeat(198)}😀…`);
    });
  });

  // spec/09 § Chat completion — a running batch's member is skipped for both
  // completion and failure (spec/14 § Batch mode): that suppression is the
  // whole feature, and the batch's own check-in notification stands in.
  describe('a turn the user heard in a call (spec/09 § Said in a call)', () => {
    const err = (message: string) => ({ code: 'sdk_error', message, at: 0 });

    test('a finished turn the host says was said in a call is silent', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnSpokenInCall: true }));
      expect(routed).toEqual([]);
    });

    test('a failure the call said is silent too', async () => {
      await seedRunning('c1');
      await feed(
        state('c1', { activity: 'errored', turnSpokenInCall: true, lastError: err('boom') }),
      );
      expect(routed).toEqual([]);
    });

    test('the next turn, not said in a call, rings: the mark is per turn', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnSpokenInCall: true }));
      await feed(state('c1', { activity: 'running' }));
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    test('a failure the call did not say still rings', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'errored', lastError: err('boom') }));
      expect(routed).toHaveLength(1);
    });

    test('a chat still owed its ring is silent when the turn that finishes it was said in a call', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', backgroundTasks: 1 }));
      await feed(state('c1', { activity: 'running', turnOrigin: 'machine' }));
      await feed(
        state('c1', {
          activity: 'idle',
          turnOrigin: 'machine',
          backgroundTasks: 0,
          turnSpokenInCall: true,
        }),
      );
      expect(routed).toEqual([]);
    });
  });

  describe('a running batch member (spec/14 § Batch mode)', () => {
    test('a completed turn is silent for a batch member', async () => {
      batchMembers.add('c1');
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toEqual([]);
    });

    test('a failed turn is silent for a batch member too', async () => {
      batchMembers.add('c1');
      await seedRunning('c1');
      await feed(state('c1', { activity: 'errored', lastError: { message: 'boom' } }));
      expect(routed).toEqual([]);
    });

    test('a chat that is not a member is untouched by a batch running elsewhere', async () => {
      batchMembers.add('c1');
      await seedRunning('c2');
      await feed(state('c2', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });

    test('once removed from the batch, the chat notifies again', async () => {
      batchMembers.add('c1');
      await seedRunning('c1');
      batchMembers.delete('c1');
      await feed(state('c1', { activity: 'idle' }));
      expect(routed).toHaveLength(1);
    });
  });

  // User: "patch notifications are firing early before a chat has finished". A
  // turn can settle idle while the chat still owes work — a backgrounded task
  // or sub-agent in flight, or an unmet goal. The follow-up turns are host
  // turns, so the ring is deferred to the real finish rather than dropped.
  describe('a chat that settles with work still owed', () => {
    test('rings once the background tasks are done, on the machine turn that reports them', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', backgroundTasks: 2 }));
      expect(routed).toEqual([]);

      await feed(state('c1', { activity: 'running', turnOrigin: 'machine', backgroundTasks: 1 }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine', backgroundTasks: 1 }));
      expect(routed).toEqual([]);

      await feed(state('c1', { activity: 'running', turnOrigin: 'machine', backgroundTasks: 0 }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine', backgroundTasks: 0 }));
      expect(routed).toHaveLength(1);
    });

    test('rings when the goal is met, though no further turn runs', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', goalSet: goalSet() }));
      expect(routed).toEqual([]);

      await feed(state('c1', { activity: 'running', turnOrigin: 'machine', goalSet: goalSet() }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine', goalSet: goalSet() }));
      expect(routed).toEqual([]);

      await feed(
        state('c1', { activity: 'idle', turnOrigin: 'machine', goalSet: goalSet('complete') }),
      );
      expect(routed).toHaveLength(1);
    });

    test('rings only once', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', backgroundTasks: 1 }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', backgroundTasks: 0 }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', backgroundTasks: 0 }));
      expect(routed).toHaveLength(1);
    });

    test('a stop clears what was owed', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', backgroundTasks: 1 }));
      await feed(state('c1', { activity: 'running', turnOrigin: 'user', backgroundTasks: 1 }));
      await feed(state('c1', { activity: 'idle', stoppedBy: 'user', backgroundTasks: 1 }));
      await feed(state('c1', { activity: 'idle', stoppedBy: 'user', backgroundTasks: 0 }));
      expect(routed).toEqual([]);
    });

    test('a message sent just after a turn settles does not ring for that turn again', async () => {
      const text = { turnSummary: 'Dug over the top bed.' };
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', ...text }));
      expect(routed).toHaveLength(1);

      notifier.userWaiting('c1');
      // The settled turn's last frame, and then the new turn, which says nothing.
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', ...text }));
      expect(routed).toHaveLength(1);
      await feed(state('c1', { activity: 'running', turnOrigin: 'user', turnSummary: null }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'user', turnSummary: null }));
      expect(routed.map((r) => r.event.message.endsWith(' finished'))).toEqual([false, true]);
    });

    test('a person who sent a message is told when it ends, though a machine turn ran last', async () => {
      await seedRunning('c1');
      notifier.userWaiting('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine' }));
      expect(routed).toHaveLength(1);
    });

    test('a host-only chat never starts owing', async () => {
      await seedRunning('c1');
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine', backgroundTasks: 0 }));
      await feed(state('c1', { activity: 'idle', turnOrigin: 'machine', backgroundTasks: 0 }));
      expect(routed).toEqual([]);
    });
  });
});
