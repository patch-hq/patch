import { spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import { prompts } from '../promptStore.js';
import type { ChatPart } from './context.js';
import { openDecisions } from './decisions.js';
import { JUDGE_LIMITS } from './judgeLimits.js';

export type JudgeReadsHost = ChatPart<'delegates' | 'watch' | 'wake'>;

/** What a judge reads of its working chat, within one check's allowance, and the facts the host holds about it. */
export class JudgeReads {
  /** What each running check has read so far; created when the check starts. */
  private readonly spent = new Map<string, { bytes: number; calls: number; readChat: boolean }>();

  constructor(private readonly host: JudgeReadsHost) {}

  begin(judgeChatId: string): void {
    this.spent.set(judgeChatId, { bytes: 0, calls: 0, readChat: false });
  }

  end(judgeChatId: string): void {
    this.spent.delete(judgeChatId);
  }

  /**
   * Counts `answer` to a chat-reading tool against the check when `callerChatId` is a judge;
   * `readChatId` is the chat it is the record of. Returns what the judge is told instead when the
   * answer does not fit the allowance, else null. An answer not given costs its call and no bytes,
   * so a smaller read can still fit.
   */
  charge(callerChatId: string, answer: object, readChatId?: string): string | null {
    if (!this.host.delegates.isJudge(callerChatId)) return null;
    const used = this.spent.get(callerChatId);
    if (used === undefined) throw new Error('no check is reading');
    used.calls += 1;
    const bytes = used.bytes + JSON.stringify(answer).length;
    if (used.calls > JUDGE_LIMITS.readCalls || bytes > JUDGE_LIMITS.readBytes) {
      return prompts.text('goal.judge.budget');
    }
    used.bytes = bytes;
    used.readChat ||= readChatId === this.host.delegates.parentOf(callerChatId);
    return null;
  }

  /** Whether the running check has been given any of its working chat's record. */
  hasReadChat(judgeChatId: string): boolean {
    return this.spent.get(judgeChatId)?.readChat === true;
  }

  /** What the chat has running or armed, and what waits on the user: facts the host holds, not the agent's word. */
  status(chatId: string): object {
    const { host } = this;
    const wake = host.wake.peek(chatId);
    const watches = host.watch.list(chatId);
    return {
      agents: host.delegates.running(chatId).map((d) => d.label),
      watches: watches
        .filter((w) => w.status === 'running')
        .map((w) => ({ description: w.description })),
      endedWatches: watches
        .filter((w) => w.status !== 'running')
        .slice(0, 5)
        .map((w) => ({ description: w.description, status: w.status, exitCode: w.exitCode })),
      wake:
        wake === null
          ? null
          : {
              due: spokenTime(wake.fireAt, host.now(), accountTimeZone()),
              recurring: wake.every !== undefined,
              message: wake.message.slice(0, 120),
            },
      waitingOnUser: openDecisions(host.chatState.require(chatId)).map((d) => d.title),
    };
  }
}
