import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../../src/chatRunner.js';
import { createMetaStore } from '../../src/meta.js';
import type { SdkBackend, SdkRunOptions } from '../../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../../src/testingAccountService.js';
import { withSessions } from '../support/sessions.js';

/** What a scripted judge does with one check: the arguments of its `give_verdict` call, or null to stop without one. */
export type Judge = (
  statement: string,
  tool: NonNullable<SdkRunOptions['answerTool']>,
) => unknown | null | Promise<unknown | null>;

/** A daemon whose goal judge chats read the working chat (unless `judgeReads` says not) and are scripted by `judge`, and whose agent says "ok" to everything. */
export function goalHarness(
  judge: Judge,
  opts: { now?: () => number; backend?: () => Promise<void>; judgeReads?: () => boolean } = {},
) {
  const prompts: string[] = [];
  const judged: Array<{ statement: string; options: SdkRunOptions; replies: string[] }> = [];
  const events: WireEvent[] = [];
  const backend: SdkBackend = withSessions({
    run: async function* (o) {
      if (o.answerTool) {
        const record = { statement: o.prompt, options: o, replies: [] as string[] };
        judged.push(record);
        if (opts.judgeReads?.() ?? true) {
          daemon.goals.reads.charge(o.chatId!, {}, daemon.delegates.parentOf(o.chatId!));
        }
        const args = await judge(o.prompt, o.answerTool);
        if (args !== null) record.replies.push(o.answerTool.reply!(args).text);
        yield { type: 'assistant', content: 'judged', sessionId: `judge-${judged.length}` };
        yield { type: 'result', sessionId: `judge-${judged.length}` };
        return;
      }
      prompts.push(o.prompt);
      await opts.backend?.();
      yield { type: 'assistant', content: 'ok', sessionId: 'sess-1' };
      yield { type: 'result', sessionId: 'sess-1' };
    },
  });
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-goal-folder-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-goal-meta-'))),
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: (ev) => events.push(ev),
    logger: pino({ level: 'silent' }),
    now: opts.now ?? (() => Date.now()),
    generateChatId: () => `chat-${++id}`,
    goalModel: () => 'judge-model',
  });
  return { daemon, folder, prompts, judged, events };
}

export const verdict = (outcome: 'complete' | 'not_complete' | 'waiting', message?: string) => ({
  outcome,
  ...(message === undefined ? {} : { message }),
});

/** Wait until `done` holds, polling the event loop. */
export async function until(done: () => boolean, what = 'condition', ms = 3000): Promise<void> {
  const start = Date.now();
  while (!done()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
