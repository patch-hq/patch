import { spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import { clip, textOf } from '../goalRender.js';
import { prompts } from '../promptStore.js';
import { readTrack } from '../readTrack.js';
import type { ChatPart } from './context.js';
import { openDecisions } from './decisions.js';
import { JUDGE_LIMITS } from './judgeLimits.js';

export type JudgeReadsHost = ChatPart<'chatLog' | 'delegates' | 'watch' | 'wake'>;

/** One entry of the working chat's record, as the judge reads it. */
interface RecordLine {
  seq: number;
  kind: string;
  text: string;
}

const MATCH_LIMIT = 20;
const PAGE_LIMIT = 25;
const EXCERPT = 240;
const ENTRY = 4000;

/** What the judge's three record tools return, within one check's allowance. */
export class JudgeReads {
  /** What each running check has read so far; created when the check starts. */
  private readonly spent = new Map<string, { bytes: number; calls: number }>();

  constructor(private readonly host: JudgeReadsHost) {}

  begin(judgeChatId: string): void {
    this.spent.set(judgeChatId, { bytes: 0, calls: 0 });
  }

  end(judgeChatId: string): void {
    this.spent.delete(judgeChatId);
  }

  /** The record's entries whose text contains `query`, newest first. */
  search(judgeChatId: string, chatId: string, query: string): object {
    const needle = query.toLowerCase();
    const matches = this.lines(chatId, 0)
      .filter((l) => l.text.toLowerCase().includes(needle))
      .reverse()
      .slice(0, MATCH_LIMIT)
      .map((l) => ({ ...l, text: excerpt(l.text, needle) }));
    return this.within(judgeChatId, { matches });
  }

  /** A page of the record from `fromSeq`, oldest first. */
  read(judgeChatId: string, chatId: string, fromSeq: number, limit = PAGE_LIMIT): object {
    const page = this.lines(chatId, fromSeq).slice(0, Math.min(limit, PAGE_LIMIT));
    const last = page.at(-1);
    return this.within(judgeChatId, {
      entries: page.map((l) => ({ ...l, text: clip(l.text, ENTRY) })),
      ...(last !== undefined ? { nextFromSeq: last.seq + 1 } : {}),
    });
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

  private lines(chatId: string, fromSeq: number): RecordLine[] {
    const { host } = this;
    const meta = host.metaStore.read(chatId);
    if (!meta) throw new Error(`no chat ${chatId}`);
    const out: RecordLine[] = [];
    for (const { event } of readTrack(
      host.chatLog,
      chatId,
      meta,
      meta.activeBranchId,
      fromSeq - 1,
    )) {
      const e = event as unknown as Record<string, unknown>;
      const seq = Number(e['seq']);
      if (e['type'] === 'chat.message') {
        out.push({ seq, kind: String(e['role']), text: String(e['content'] ?? '') });
      } else if (e['type'] === 'chat.tool_call') {
        out.push({ seq, kind: `call ${String(e['tool'])}`, text: textOf(e['args']) });
      } else if (e['type'] === 'chat.tool_result') {
        out.push({ seq, kind: `result ${String(e['tool'])}`, text: textOf(e['result']) });
      }
    }
    return out;
  }

  /** `answer`, unless this check has used its allowance, in which case the judge is told to rule on what it has. */
  private within(judgeChatId: string, answer: object): object {
    const used = this.spent.get(judgeChatId);
    if (used === undefined) throw new Error('no check is reading');
    used.calls += 1;
    used.bytes += JSON.stringify(answer).length;
    return used.calls > JUDGE_LIMITS.readCalls || used.bytes > JUDGE_LIMITS.readBytes
      ? { note: prompts.text('goal.judge.budget') }
      : answer;
  }
}

function excerpt(text: string, needle: string): string {
  const at = text.toLowerCase().indexOf(needle);
  const from = Math.max(0, at - EXCERPT / 2);
  return clip(text.slice(from, from + EXCERPT), EXCERPT);
}
