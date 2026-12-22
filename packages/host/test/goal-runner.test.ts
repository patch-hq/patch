// spec/04 § Goals: a goal's judge chat is sent the agent's last message at each stop and answers
// through `give_verdict`; the host applies the verdict and sends the agent on.

import { describe, expect, it } from 'vitest';
import { JUDGE_LIMITS } from '../src/chat/judgeLimits.js';
import { goalHarness, tick, until, verdict } from './support/goalHarness.js';

const state = (h: ReturnType<typeof goalHarness>, chatId: string) =>
  h.daemon.chatState.require(chatId);

async function started(judge: Parameters<typeof goalHarness>[0], goals: string[] = ['ship it']) {
  const h = goalHarness(judge);
  const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
  await h.daemon.goals.set(chatId, {
    goals: goals.map((title, i) => ({ id: `g${i}`, title, instructions: '', items: [] })),
  });
  return { ...h, chatId };
}

const stop = (h: Awaited<ReturnType<typeof started>>, message = 'go', localId = 'L1') =>
  h.daemon.intake.sendInput({ chatId: h.chatId, message, localId });

describe('a check', () => {
  it('asks the goal’s hidden judge chat once the chat stops, and completes the goal on its verdict', async () => {
    const h = await started(() => verdict('complete'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the goal to complete');

    expect(h.judged).toHaveLength(1);
    expect(h.judged[0]!.statement).toContain('ok');
    const set = state(h, h.chatId).goalSet!;
    const judgeChatId = set.goals[0]!.judgeChatId!;
    const judge = state(h, judgeChatId);
    expect(judge.subagent).toMatchObject({ parentChatId: h.chatId, judge: { goalId: 'g0' } });
    expect(judge.model).toBe('judge-model');
    expect(set.lastCheck).toMatchObject({ result: 'complete' });
    expect(set.check).toBeNull();
    expect(h.judged[0]!.replies).toEqual([expect.stringContaining('')]);
  });

  it('runs the judge read-only, with its own step cap and confined to the folder', async () => {
    const h = await started(() => verdict('complete'));
    await stop(h);
    await until(() => h.judged.length === 1, 'the judge to run');
    const { options } = h.judged[0]!;
    expect(options.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(options.maxTurns).toBe(JUDGE_LIMITS.steps);
    expect(options.confineReadsTo).toBe(h.folder);
    expect(options.answerTool?.name).toBe('give_verdict');
    expect(options.extraMcpServers).toEqual([]);
  });

  it('sends the agent on when the goal is not complete, and checks again at the next stop', async () => {
    let n = 0;
    const h = await started(() =>
      ++n === 1 ? verdict('not_complete', 'The changelog is missing.') : verdict('complete'),
    );
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the second check');
    expect(h.prompts).toHaveLength(2);
    expect(h.prompts[1]).toContain('The changelog is missing.');
    expect(h.judged).toHaveLength(2);
    expect(state(h, h.chatId).goalSet!.goals[0]!.judgeChatId).not.toBeNull();
  });

  it('keeps one judge chat per goal across checks', async () => {
    let n = 0;
    const h = await started(() =>
      ++n === 1 ? verdict('not_complete', 'again') : verdict('complete'),
    );
    await stop(h);
    await until(() => h.judged.length === 2, 'two checks');
    expect(h.daemon.chatState.childrenOf(h.chatId).filter((c) => c.subagent?.judge)).toHaveLength(
      1,
    );
  });

  it('does nothing for a waiting verdict but record it', async () => {
    const h = await started(() => verdict('waiting', 'the build'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck?.result === 'waiting', 'waiting');
    await tick(100);
    expect(h.prompts).toHaveLength(1);
    expect(h.judged).toHaveLength(1);
    expect(state(h, h.chatId).goalSet!.check).toBeNull();
  });

  it('posts what only the user can do as a card, which marks the chat as needing them', async () => {
    let n = 0;
    const h = await started(() =>
      ++n === 1
        ? { outcome: 'needs_you', asks: ['Turn on wireless debugging', 'Check the close button'] }
        : verdict('complete'),
    );
    await stop(h);
    const cards = () => state(h, h.chatId).decisions.filter((d) => d.status === 'open');
    await until(() => cards().length === 1, 'the card');
    expect(cards()[0]!.items!.map((i) => i.text)).toEqual([
      'Turn on wireless debugging',
      'Check the close button',
    ]);
    const facts = h.events.flatMap((e) =>
      e.type === 'host.chat_facts' ? e.chats.filter((c) => c.chatId === h.chatId) : [],
    );
    expect(facts.at(-1)!.declaredQuestion).toBe(true);
    expect(h.events).toContainEqual(
      expect.objectContaining({ line: expect.objectContaining({ needsUser: true }) }),
    );
    expect(state(h, h.chatId).goalSet!.lastCheck!.result).toBe('waiting');
    await tick(100);
    expect(h.judged).toHaveLength(1);

    // Answered with a message, not the card: the goal is checked again and the card goes.
    await stop(h, 'both done', 'L2');
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the next check');
    expect(cards()).toEqual([]);
  });

  it('refuses needs_you with nothing asked, and takes the card back when the goal is cleared', async () => {
    const replies: string[] = [];
    const h = await started((_statement, tool) => {
      replies.push(tool.reply!({ outcome: 'needs_you' }).text);
      return { outcome: 'needs_you', asks: ['Sign the form'] };
    });
    await stop(h);
    const open = () => state(h, h.chatId).decisions.filter((d) => d.status === 'open').length;
    await until(() => open() === 1, 'the card');
    expect(replies[0]).toContain('asks');
    await h.daemon.goals.setProse(h.chatId, null);
    expect(open()).toBe(0);
  });

  it('starts the next goal when one completes', async () => {
    const h = await started(() => verdict('complete'), ['first', 'second']);
    await stop(h);
    await until(() => h.prompts.length === 2, 'the next goal’s turn');
    expect(h.prompts[1]).toContain('second');
    expect(state(h, h.chatId).goalSet!.current).toBe(1);
  });

  it('is not made after a turn that failed', async () => {
    const h = goalHarness(() => verdict('complete'), {
      backend: async () => {
        throw new Error('boom');
      },
    });
    const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
    await h.daemon.goals.setProse(chatId, 'ship it');
    await h.daemon.intake
      .sendInput({ chatId, message: 'go', localId: 'L1' })
      .catch(() => undefined);
    await tick(150);
    expect(h.judged).toHaveLength(0);
  });
});

describe('a check that does not decide', () => {
  it('is shown as failed, is not repeated for the same stop, and runs again after new work', async () => {
    let n = 0;
    const h = await started(() => (++n === 1 ? null : verdict('complete')));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck?.result === 'failed', 'failure');
    await tick(100);
    expect(h.judged).toHaveLength(1);
    expect(state(h, h.chatId).goalSet!.check).toBeNull();

    await stop(h, 'more', 'L2');
    await until(
      () => state(h, h.chatId).goalSet?.endedAt !== undefined,
      'the retry at the next stop',
    );
    expect(h.judged).toHaveLength(2);
  });

  it('lets the judge correct a refused verdict inside its own run', async () => {
    const replies: string[] = [];
    const h = await started((_statement, tool) => {
      replies.push(
        tool.reply!({ outcome: 'complete', items: [{ id: 'nope', mark: 'done', note: 'x' }] }).text,
      );
      return verdict('complete');
    });
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the corrected verdict');
    expect(replies[0]).toContain('nope');
  });
});

describe('a judge chat’s life', () => {
  const judgeOf = (h: Awaited<ReturnType<typeof started>>) =>
    state(h, h.chatId).goalSet!.goals[0]!.judgeChatId!;

  it('goes when its goal leaves the set', async () => {
    const h = await started(() => verdict('waiting', 'x'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck !== null, 'a check');
    const judgeChatId = judgeOf(h);
    await h.daemon.goals.set(h.chatId, {
      goals: [{ id: 'other', title: 'else', instructions: '', items: [] }],
    });
    expect(state(h, judgeChatId).status).toBe('deleted');
  });

  it('goes when the goals are cleared', async () => {
    const h = await started(() => verdict('waiting', 'x'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck !== null, 'a check');
    const judgeChatId = judgeOf(h);
    await h.daemon.goals.setProse(h.chatId, null);
    expect(state(h, judgeChatId).status).toBe('deleted');
  });

  it('goes when the working chat is deleted', async () => {
    const h = await started(() => verdict('waiting', 'x'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck !== null, 'a check');
    const judgeChatId = judgeOf(h);
    await h.daemon.lifecycle.setDeleted(h.chatId, true);
    expect(state(h, judgeChatId).status).toBe('deleted');
  });

  it('is not listed among the chat’s agents', async () => {
    const h = await started(() => verdict('waiting', 'x'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck !== null, 'a check');
    expect(h.daemon.delegates.list(h.chatId)).toEqual([]);
  });
});

describe('the cost of deciding whether a check is due', () => {
  it('reads no record, however often state changes or long the chat is', async () => {
    const h = await started(() => verdict('waiting', 'x'));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.lastCheck !== null, 'a check');
    const { chatLog } = h.daemon;
    let reads = 0;
    for (const name of ['readEvents', 'readTail'] as const) {
      const original = chatLog[name].bind(chatLog);
      (chatLog as unknown as Record<string, unknown>)[name] = (...args: never[]) => {
        reads += 1;
        return (original as (...a: never[]) => unknown)(...args);
      };
    }
    for (let i = 0; i < 2000; i++) h.daemon.emitState(h.chatId);
    expect(reads).toBe(0);
    expect(h.judged).toHaveLength(1);
  });
});
