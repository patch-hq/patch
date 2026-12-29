// spec/04 § Branching — "Every branch can take input and run independently":
// several branches of one chat can be mid-turn at once, each in its own
// session; permissions/questions route to the branch that raised them;
// archiving/stopping the chat stops every branch; the sidebar's aggregate
// status reflects the chat as a whole; and a side branch can send its
// conclusion back into its parent track.

import { TurnFailedError } from '../src/providers/claude/limits.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { editPrompts, resetPrompts } from './helpers/promptEdits.js';

afterEach(resetPrompts);
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { DEFAULT_AUTO_JOBS } from '@patch/wire';
import type { ChatBranchesEvent, ChatMessageEvent, ChatStateEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { readBack } from './helpers/readBack.js';
import { asServerSees } from './serverView.js';
import { forkAt, sideAt } from './forkPointFromLog.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(
  opts: {
    turnDelayMs?: number;
    onTurnEnd?: (chatId: string, accountId: string | undefined) => void;
    generateTitle?: (input: {
      chatId: string;
      userMessage: string;
      folder: string;
    }) => Promise<string | null>;
    summarizeBranchSendBack?: (input: {
      chatId: string;
      branchId: string;
      folder: string;
      firstMessage: string;
      lastAssistantText: string;
    }) => Promise<string>;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-parbranch-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-parbranch-folder-'));
  mkdirSync(folder, { recursive: true });
  const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-parbranch-projects-'));
  const sdk = createMockSdkBackend({
    claudeProjectsRoot: projectsRoot,
    ...(opts.turnDelayMs !== undefined ? { turnDelayMs: opts.turnDelayMs } : {}),
  });
  const events: WireEvent[] = [];
  const metaStore = createMetaStore(home);
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    ...(opts.onTurnEnd ? { onTurnEnd: opts.onTurnEnd } : {}),
    ...(opts.generateTitle ? { generateTitle: opts.generateTitle } : {}),
    ...(opts.summarizeBranchSendBack
      ? { summarizeBranchSendBack: opts.summarizeBranchSendBack }
      : {}),
  });
  return { daemon, sdk, events, folder, metaStore };
}

function replay(daemon: Daemon, chatId: string, branchId?: string): WireEvent[] {
  return readBack(daemon, chatId, branchId !== undefined ? { branchId } : {});
}

function userMessages(events: WireEvent[]): Array<{ seq: number; content: string }> {
  return events
    .filter(
      (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
        e.type === 'chat.message' && e.role === 'user',
    )
    .map((e) => ({ seq: e.seq, content: e.content }));
}

/** The assistant's replies: the entries a side thread hangs off. */
function replies(events: WireEvent[]): Array<{ seq: number; content: string }> {
  return events
    .filter(
      (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
        e.type === 'chat.message' && e.role === 'assistant',
    )
    .map((e) => ({ seq: e.seq, content: e.content }));
}

function lastBranches(events: WireEvent[]): ChatBranchesEvent {
  const all = events.filter((e): e is ChatBranchesEvent => e.type === 'chat.branches');
  const last = all[all.length - 1];
  if (!last) throw new Error('no chat.branches event emitted');
  return last;
}

/** The chat's state now, as the server reads it from every fact so far. */
function lastState(events: WireEvent[]): ChatStateEvent {
  const frames = events.filter((e): e is ChatStateEvent => e.type === 'chat.state');
  const last = frames[frames.length - 1];
  if (!last) throw new Error('no chat.state event emitted');
  // Read the last frame again after everything since it, as the server would.
  return asServerSees([...events, last]).at(-1) as ChatStateEvent;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Waits for a fact instead of sleeping: a fixed sleep is too short on a loaded machine. */
const until = (check: () => void): Promise<void> =>
  vi.waitFor(check, { timeout: 10_000, interval: 1 });

describe('spec/04 § Branching — parallel branches', () => {
  it('two side branches run genuinely concurrently, not serially', async () => {
    const { daemon, sdk, events, folder } = setup({ turnDelayMs: 120 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    // Count the turns in flight at once, rather than timing them: "faster than
    // two turns back to back" measured the host as much as the host, and
    // a loaded runner failed it with both turns running together. Concurrent
    // means both were mid-turn at the same moment.
    let inFlight = 0;
    let peak = 0;
    const run = sdk.run.bind(sdk);
    sdk.run = (opts) =>
      (async function* () {
        inFlight++;
        peak = Math.max(peak, inFlight);
        try {
          yield* run(opts);
        } finally {
          inFlight--;
        }
      })();
    const a = sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'side A', localId: 'a' });
    const b = sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'side B', localId: 'b' });
    await Promise.all([a, b]);
    expect(peak).toBe(2);

    const graph = lastBranches(events);
    expect(graph.branches).toHaveLength(3); // root + 2 side branches
    const [, sideA, sideB] = graph.branches;
    expect(userMessages(replay(daemon, chatId, sideA!.branchId)).map((m) => m.content)).toContain(
      'side A',
    );
    expect(userMessages(replay(daemon, chatId, sideB!.branchId)).map((m) => m.content)).toContain(
      'side B',
    );
    // Neither side branch's content reached the main track's own replay.
    const onMain = userMessages(replay(daemon, chatId)).map((m) => m.content);
    expect(onMain).not.toContain('side A');
    expect(onMain).not.toContain('side B');
  });

  it("a side branch's own question routes to it, tagged with its branchId — the active branch is unaffected", async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    events.length = 0;
    const sidePromise = sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: '[[sensitive-file-permission]] please',
      localId: 's1',
    });
    // Let the side branch reach its permission request before asserting.
    await until(() => expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true));

    const graph = lastBranches(events);
    const sideBranchId = graph.branches[1]!.branchId;
    const req = events.find((e) => e.type === 'chat.permission_request');
    expect(req).toBeDefined();
    expect((req as { branchId?: string }).branchId).toBe(sideBranchId);

    // The chat's aggregate status reflects it ("needs you")...
    const state = lastState(events);
    expect(state.activity).toBe('awaiting-permission');

    // ...but the ACTIVE branch's own turn was never touched — nothing is
    // running on it, and answering the side branch's question must not be
    // required for the main track to keep working.
    await daemon.intake.sendInput({ chatId, message: 'meanwhile, on main', localId: 'main-1' });
    expect(userMessages(replay(daemon, chatId)).map((m) => m.content)).toContain(
      'meanwhile, on main',
    );

    // Answer the side branch's question so its turn settles cleanly.
    const requestId = (req as { requestId: string }).requestId;
    daemon.permissions.respond({ requestId, decision: 'approve' });
    await sidePromise;
  });

  it('a side thread message is accepted once it is written down, while its turn waits on a permission', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    await sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'aside', localId: 's1' });
    const branchId = lastBranches(events).branches[1]!.branchId;

    await daemon.admission.submitInput({
      chatId,
      branchId,
      message: '[[sensitive-file-permission]] please',
      localId: 's2',
    });

    await until(() => expect(events.some((e) => e.type === 'chat.permission_request')).toBe(true));
    const { requestId } = events.find((e) => e.type === 'chat.permission_request') as {
      requestId: string;
    };
    daemon.permissions.respond({ requestId, decision: 'approve' });
  });

  it('archiving the chat stops every branch, not just the active one', async () => {
    const { daemon, events, folder, metaStore } = setup({ turnDelayMs: 200 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    const sidePromise = sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'a long side thread',
      localId: 's1',
    });
    // let the side branch's turn actually start
    await until(() =>
      expect(lastBranches(events).branches.some((b) => b.running === true)).toBe(true),
    );

    await daemon.lifecycle.setArchived(chatId, true);
    // The abort unblocks the side branch's own turn promptly rather than
    // waiting out the full 200ms delay.
    await sidePromise;

    expect(metaStore.read(chatId)!.status).toBe('archived');
    const state = lastState(events);
    expect(state.activity).toBe('idle');
  });

  it('the sidebar status aggregates: a side branch working shows the chat as a whole working', async () => {
    const { daemon, events, folder } = setup({ turnDelayMs: 150 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    // The active branch is idle; only a side branch is working.
    expect(lastState(events).activity).toBe('idle');

    const sidePromise = sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'side work',
      localId: 's1',
    });
    await until(() => expect(lastState(events).activity).toBe('running'));

    await sidePromise;
    expect(lastState(events).activity).toBe('idle');
  });

  it('a side branch is named from its first message, like a chat', async () => {
    const { daemon, events, folder } = setup({
      generateTitle: async ({ userMessage }) => `Re: ${userMessage.slice(0, 20)}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    await sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'name me please',
      localId: 's1',
    });
    // Title generation is fire-and-forget: wait for the name to land.
    await until(() => expect(lastBranches(events).branches[1]!.name).toBe('Re: name me please'));
  });

  it('a side branch has `running: true` on chat.branches while its turn is in flight, cleared once it settles', async () => {
    const { daemon, events, folder } = setup({ turnDelayMs: 100 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    const sidePromise = sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'side work',
      localId: 's1',
    });
    await until(() => expect(lastBranches(events).branches[1]?.running).toBe(true));
    const sideBranchId = lastBranches(events).branches[1]!.branchId;
    // The active (root) branch is untouched by the side branch's own flag.
    expect(lastBranches(events).branches[0]!.running).toBeUndefined();

    await sidePromise;
    expect(lastBranches(events).branches.find((b) => b.branchId === sideBranchId)!.running).toBe(
      undefined,
    );
  });

  it('a side thread can branch again off a message inside another side thread, parented to it (not to the active branch)', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    await sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'go find out something',
      localId: 's1',
    });
    const sideBranchId = lastBranches(events).branches[1]!.branchId;
    // The last reply on the side branch is its OWN first turn's answer —
    // forking off that is what exercises nesting off content that lives only
    // on the side branch's own track.
    const sideFirstTurn = replies(replay(daemon, chatId, sideBranchId)).at(-1)!;

    await sideAt(daemon, {
      chatId,
      branchId: sideBranchId,
      seq: sideFirstTurn.seq,
      message: 'nested question',
      localId: 's2',
    });

    const graph = lastBranches(events);
    expect(graph.branches).toHaveLength(3);
    const nested = graph.branches[2]!;
    expect(nested.parentBranchId).toBe(sideBranchId);
    expect(nested.sideThread).toBe(true);
    expect(userMessages(replay(daemon, chatId, nested.branchId)).map((m) => m.content)).toContain(
      'nested question',
    );
    // Shares the prefix up to and including the message it hung off — the
    // side branch's own first turn — not the main track's.
    expect(userMessages(replay(daemon, chatId, nested.branchId)).map((m) => m.content)).toContain(
      'go find out something',
    );
  });

  it('nesting a side thread off an unknown branch is refused (branch_not_found), creating nothing', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    events.length = 0;
    await sideAt(daemon, {
      chatId,
      branchId: 'no-such-branch',
      seq: firstTurn.seq,
      message: 'nested question',
      localId: 's2',
    });

    const err = events.find((e) => e.type === 'chat.error');
    expect(err).toBeDefined();
    expect((err as { error: { code: string } }).error.code).toBe('branch_not_found');
    expect(daemon.branches.event(chatId).branches).toHaveLength(1); // just root — nothing created
  });

  it('a renamed branch is never overwritten by generation', async () => {
    const { daemon, folder, metaStore } = setup({
      generateTitle: async () => 'Generated Name',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    await sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'hi', localId: 's1' });
    const sideBranchId = metaStore.read(chatId)!.branches![1]!.branchId;

    daemon.branches.rename(chatId, sideBranchId, 'My Own Name');
    await sleep(10);

    expect(metaStore.read(chatId)!.branches!.find((b) => b.branchId === sideBranchId)!.name).toBe(
      'My Own Name',
    );
  });

  it('a side turn is an ordinary turn: it gets the tools guidance and its end is accounted like any other', async () => {
    const ended: string[] = [];
    const { daemon, sdk, folder } = setup({ onTurnEnd: (chatId) => ended.push(chatId) });
    editPrompts({ 'agent.tools-guidance': 'TOOLS' });
    const prompts: Array<string | undefined> = [];
    const realRun = sdk.run.bind(sdk);
    sdk.run = ((o) => {
      prompts.push(o.toolsPrompt);
      return realRun(o);
    }) as typeof sdk.run;
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    await sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'side work', localId: 's1' });

    expect(prompts).toEqual(['TOOLS', 'TOOLS']);
    expect(ended).toEqual([chatId, chatId]);
  });

  it('a side turn that fails permanently is not retried: the error is on its own track and the chat is as it was', async () => {
    const { daemon, sdk, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    let attempts = 0;
    const realRun = sdk.run.bind(sdk);
    sdk.run = ((o) => {
      if (!o.prompt.includes('side boom')) return realRun(o);
      attempts += 1;
      return (async function* () {
        yield* [];
        throw new TurnFailedError('API Error: 400 invalid_request_error', undefined, false, true);
      })();
    }) as typeof sdk.run;
    await sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'side boom', localId: 's1' });

    const sideBranchId = lastBranches(events).branches[1]!.branchId;
    const ending = daemon.chatLog
      .read(chatId)
      .find((r) => r.branchId === sideBranchId && r.rec.k === 'turn.end');
    expect(ending?.rec).toMatchObject({
      outcome: 'failed',
      error: { code: 'sdk_error', message: 'API Error: 400 invalid_request_error' },
    });
    expect(attempts).toBe(1);
    expect(lastState(events).activity).toBe('idle');
    expect(lastBranches(events).branches.find((b) => b.branchId === sideBranchId)!.running).toBe(
      undefined,
    );
  });

  it('a branch stays running across the messages queued behind its turn, and is cleared once', async () => {
    const { daemon, events, folder } = setup({ turnDelayMs: 60 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    const sideRun = sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'one', localId: 's1' });
    await until(() => expect(lastBranches(events).branches[1]?.running).toBe(true));
    const sideBranchId = lastBranches(events).branches[1]!.branchId;
    await daemon.intake.sendInput({
      chatId,
      branchId: sideBranchId,
      message: 'two',
      localId: 's2',
    });
    await sideRun;

    const flags = events
      .filter((e): e is ChatBranchesEvent => e.type === 'chat.branches')
      .map((e) => e.branches.find((b) => b.branchId === sideBranchId)?.running === true);
    const whileRunning = flags.slice(flags.indexOf(true));
    expect(whileRunning.filter((on, i) => i === 0 || on !== whileRunning[i - 1])).toEqual([
      true,
      false,
    ]);
    expect(userMessages(replay(daemon, chatId, sideBranchId)).map((m) => m.content)).toContain(
      'two',
    );
  });
});

describe('spec/04 § Send back summary switch', () => {
  it("off by default: the row carries the branch's own last words and the summariser is never asked", async () => {
    let asked = 0;
    const { daemon, events, folder } = setup({
      summarizeBranchSendBack: async () => {
        asked += 1;
        return 'A summary';
      },
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    await sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'look', localId: 's1' });
    const sideBranchId = lastBranches(events).branches[1]!.branchId;
    await daemon.branches.sendBackToParent(chatId, sideBranchId);
    expect(asked).toBe(0);
  });

  it('on, the summariser writes the line', async () => {
    let asked = 0;
    const { daemon, events, folder } = setup({
      summarizeBranchSendBack: async () => {
        asked += 1;
        return 'A summary';
      },
    });
    daemon.setAutoJobs({ ...DEFAULT_AUTO_JOBS, sendBackSummary: true });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;
    await sideAt(daemon, { chatId, seq: firstTurn.seq, message: 'look', localId: 's1' });
    const sideBranchId = lastBranches(events).branches[1]!.branchId;
    await daemon.branches.sendBackToParent(chatId, sideBranchId);
    expect(asked).toBe(1);
  });
});

describe('spec/04 § Send back', () => {
  it("a side branch's conclusion posts into its parent as a quiet row, and the parent's NEXT turn receives it", async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = replies(replay(daemon, chatId))[0]!;

    await sideAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'go find out something',
      localId: 's1',
    });
    const graph = lastBranches(events);
    const sideBranchId = graph.branches[1]!.branchId;

    events.length = 0;
    const result = await daemon.branches.sendBackToParent(chatId, sideBranchId);
    expect(result).toEqual({ ok: true });

    // The quiet row landed live, on the parent (main) track.
    const row = events.find(
      (e): e is ChatMessageEvent => e.type === 'chat.message' && e.branchSendBack !== undefined,
    );
    expect(row).toBeDefined();
    expect(row!.content).toContain('From');
    expect(row!.branchSendBack!.fromBranchId).toBe(sideBranchId);

    // The branch records that it was sent back.
    const graphAfter = lastBranches(events);
    expect(graphAfter.branches.find((b) => b.branchId === sideBranchId)!.sentBack).toBe(true);

    // The parent's NEXT turn receives the send-back as part of its own
    // context — visibly, as its own chat.note entry ahead of the turn — rather
    // than invisibly (principles.md § no invisible injection).
    events.length = 0;
    await daemon.intake.sendInput({ chatId, message: 'what happened?', localId: 'main-2' });
    const persistedUserTurn = events.find(
      (e): e is ChatMessageEvent =>
        e.type === 'chat.message' && e.role === 'user' && e.content === 'what happened?',
    );
    expect(persistedUserTurn).toBeDefined();
    const sendBackNote = events.find((e) => e.type === 'chat.note') as
      | { label: string; text: string; seq: number }
      | undefined;
    expect(sendBackNote).toBeDefined();
    expect(sendBackNote!.label).toMatch(/^From /);
    expect(sendBackNote!.text).toContain('From');
    // The note says when the side branch sent it back.
    expect(sendBackNote!.text).toMatch(/\(\d\d:\d\d [A-Z]+, [^)]+\)/);
    expect(sendBackNote!.seq).toBeLessThan(persistedUserTurn!.seq);

    // Sending back twice is refused.
    const second = await daemon.branches.sendBackToParent(chatId, sideBranchId);
    expect(second.ok).toBe(false);
  });

  it.each([true, false])(
    "carries the branch's restriction (%s) into the turn that is told of it, and no further",
    async (restricted) => {
      const { daemon, events, folder } = setup();
      const chatId = await daemon.spawner.spawn({ folder });
      await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
      const { seq } = replies(replay(daemon, chatId))[0]!;
      await sideAt(daemon, { chatId, seq, message: 'look', localId: 's1' });
      const [root, side] = lastBranches(events).branches.map((b) => b.branchId);
      await daemon.intake.sendInput({
        chatId,
        branchId: side!,
        message: 'what a page said',
        localId: 's2',
        origin: 'machine',
        restricted,
      });
      const held = (branchId: string) => daemon.permissionMode.inRestrictedTurn(chatId, branchId);
      expect([held(root!), held(side!)]).toEqual([false, restricted]);

      await daemon.branches.sendBackToParent(chatId, side!);
      const tell = (message: string) =>
        daemon.intake.sendInput({ chatId, message, localId: message, fromUser: true });
      await tell('what happened?');
      expect(held(root!)).toBe(restricted);
      await tell('and now?');
      expect(held(root!)).toBe(false);
    },
  );

  it('the root branch has no parent to send back to', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'hello', localId: 'l1' });
    const rootBranchId = daemon.branches.event(chatId).branches[0]!.branchId;

    const result = await daemon.branches.sendBackToParent(chatId, rootBranchId);
    expect(result).toEqual({ ok: false, error: expect.stringContaining('root') });
  });
});

describe('spec/04 § Branching — edit forks are unchanged', () => {
  it('an edit fork still switches the active branch, exactly as before parallel branches existed', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const firstTurn = userMessages(replay(daemon, chatId))[0]!;
    const mainSessionId = metaStore.read(chatId)!.sessionId;

    events.length = 0;
    await forkAt(daemon, {
      chatId,
      seq: firstTurn.seq,
      message: 'edited question',
      localId: 'l2',
    });

    const graph = lastBranches(events);
    expect(graph.activeBranchId).toBe(graph.branches[1]!.branchId);
    expect(metaStore.read(chatId)!.sessionId).not.toBe(mainSessionId);
  });
});
