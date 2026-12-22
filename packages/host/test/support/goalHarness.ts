import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../../src/chatRunner.js';
import type { GoalEvalInput } from '../../src/goalEvalTypes.js';
import type { Ruling, RulingItem } from '../../src/chat/goalRuling.js';
import { createMetaStore } from '../../src/meta.js';
import type { SdkBackend } from '../../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../../src/testingAccountService.js';
import { withSessions } from '../support/sessions.js';

export type Judge = (input: GoalEvalInput) => Ruling | null | Promise<Ruling | null>;

/** A daemon whose goal judge is `judge`, and whose agent says "ok" to everything. */
export function goalHarness(
  judge: Judge,
  opts: { now?: () => number; backend?: () => Promise<void> } = {},
) {
  const prompts: string[] = [];
  const judged: GoalEvalInput[] = [];
  const events: WireEvent[] = [];
  const backend: SdkBackend = withSessions({
    run: async function* (o) {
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
    // Like the real evaluator, report what the judge is asked before asking: that record lands
    // in the chat's log while the judge works.
    evaluateGoal: async (input, onAsked) => {
      judged.push(input);
      onAsked?.({ model: 'judge-model', strictness: 'review', prompt: 'judge prompt', tools: [] });
      return judge(input);
    },
  });
  return { daemon, folder, prompts, judged, events };
}

export const item = (mark: RulingItem['mark'], text = 'the work', note = 'noted'): RulingItem => ({
  mark,
  text,
  note,
});

export const ruling = (items: RulingItem[], extra: Partial<Ruling> = {}): Ruling => ({
  items,
  reason: 'carry on',
  needsYou: [],
  ...extra,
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
