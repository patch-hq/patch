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

  it('takes no verdict from a check that has not read the working chat, whatever an earlier one read', async () => {
    let checks = 0;
    const h = goalHarness(
      () => (++checks === 1 ? verdict('not_complete', 'go on') : verdict('complete')),
      { judgeReads: () => checks === 0 },
    );
    const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
    await h.daemon.goals.add(chatId, 'ship it');
    await h.daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => state(h, chatId).lastError != null, 'the second check');
    expect(h.judged[1]!.replies[0]).toContain(`has not read the working chat (${chatId})`);
    expect(state(h, chatId).goalSet!.endedAt).toBeUndefined();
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

  describe('with a card open', () => {
    const ask = (h: Awaited<ReturnType<typeof started>>, title: string) =>
      h.daemon.decisions.post(h.chatId, [{ card: { kind: 'yesno', title }, images: [] }])[0]!;
    const open = (h: Awaited<ReturnType<typeof started>>) =>
      state(h, h.chatId).decisions.filter((d) => d.status === 'open');

    it('is still made after a completed turn, and the judge reads the open title', async () => {
      const h = await started(() => verdict('waiting', 'their answer'));
      ask(h, 'Send it?');
      await stop(h);
      await until(() => h.judged.length === 1, 'the check');
      expect(h.daemon.goals.reads.status(h.chatId)).toMatchObject({ waitingOnUser: ['Send it?'] });
    });

    it('sends nothing for a waiting verdict, and the card is what shows the chat needs the user', async () => {
      const h = await started(() => verdict('waiting', 'the answer to the card'));
      ask(h, 'Send it?');
      await stop(h);
      await until(() => state(h, h.chatId).goalSet?.lastCheck?.result === 'waiting', 'waiting');
      await tick(100);
      expect(h.prompts).toHaveLength(1);
      expect(h.daemon.stateEvent.needsUser(h.chatId)).toBe(true);
    });

    it('leaves an unrelated card open when the goal completes', async () => {
      const h = await started(() => verdict('complete'));
      ask(h, 'Anything else?');
      await stop(h);
      await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the goal to complete');
      expect(open(h).map((d) => d.title)).toEqual(['Anything else?']);
    });

    it('is not voided by a card posted while the judge is running', async () => {
      const h = await started(() => {
        ask(h, 'A late question?');
        return verdict('complete');
      });
      await stop(h);
      await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the goal to complete');
      expect(open(h)).toHaveLength(1);
    });
  });

  it('refuses a needs_you verdict, which no longer exists', async () => {
    const replies: string[] = [];
    const h = await started((_statement, tool) => {
      replies.push(tool.reply!({ outcome: 'needs_you', asks: ['Sign the form'] }).text);
      return verdict('complete');
    });
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the verdict');
    expect(replies[0]).toContain('outcome must be one of complete, not_complete, waiting');
    expect(state(h, h.chatId).decisions).toEqual([]);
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
    await h.daemon.goals.add(chatId, 'ship it');
    await h.daemon.intake
      .sendInput({ chatId, message: 'go', localId: 'L1' })
      .catch(() => undefined);
    await tick(150);
    expect(h.judged).toHaveLength(0);
  });
});

describe('a check that does not decide', () => {
  it('is asked for once more in the same stop', async () => {
    let n = 0;
    const h = await started(() => (++n === 1 ? null : verdict('complete')));
    await stop(h);
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the second ask');
    expect(h.judged).toHaveLength(2);
    expect(state(h, h.chatId).lastError ?? null).toBeNull();
  });

  it('is an error on the chat after that, and the goal is reviewed again at the next stop', async () => {
    let n = 0;
    const h = await started(() => (++n <= 2 ? null : verdict('complete')));
    await stop(h);
    await until(() => state(h, h.chatId).lastError != null, 'the error');
    await tick(100);
    expect(h.judged).toHaveLength(2);
    expect(h.daemon.stateEvent.build(h.chatId)?.goalSet).toMatchObject({ phase: 'working' });

    await stop(h, 'more', 'L2');
    await until(() => state(h, h.chatId).goalSet?.endedAt !== undefined, 'the next review');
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
    await h.daemon.goals.set(h.chatId, null);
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
