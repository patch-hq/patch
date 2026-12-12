// ContextCapture (BUILD-PLAN part 3B): a manifest is written as `chat.context` only when it changes,
// Claude's waits for its `init`, a failure is in the record, and text is served only to the chat that holds it.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatContextEvent, WireEvent } from '@patch/wire';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { joinAppended } from '../../src/chat/appendedPrompt.js';
import type { TurnRun } from '../../src/chat/turnRun.js';
import { ContextCapture, type TurnCapture } from '../../src/context/capture.js';
import { ContextStore } from '../../src/context/store.js';
import type { SdkRunOptions } from '../../src/sdkBackend.js';
import { toolsPromptForCodex } from '../../src/toolsPrompt.js';
import { INIT_MESSAGE } from './fixtures.js';

const silent = pino({ level: 'silent' });
const guidance = PROMPT_CATALOGUE.get('agent.tools-guidance').default;

let home: string;
let cwd: string;
let savedConfig: string | undefined;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-capture-home-'));
  cwd = mkdtempSync(join(tmpdir(), 'patch-capture-cwd-'));
  savedConfig = process.env['CLAUDE_CONFIG_DIR'];
  // The user's real CLAUDE.md and skills must not leak into a test's manifest.
  process.env['CLAUDE_CONFIG_DIR'] = join(home, 'claude');
});
afterEach(() => {
  if (savedConfig === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
  else process.env['CLAUDE_CONFIG_DIR'] = savedConfig;
});

function setup() {
  const events: ChatContextEvent[] = [];
  const announced: WireEvent[] = [];
  let seq = 0;
  const store = new ContextStore(join(home, 'context'), silent);
  const capture = new ContextCapture(
    {
      logger: silent,
      now: () => 1_700_000_000_000,
      chatLog: { recordedHighWater: () => 42 },
      metaStore: { pathFor: (id: string) => join(home, 'chats', id, 'meta.json') },
      harnessConfig: { agentToolGroupsOff: ['timers'] },
      events: {
        nextSeq: () => (seq += 1),
        emit: (e: WireEvent) => announced.push(e),
      },
    } as never,
    store,
  );
  const run = (chatId = 'c1'): TurnRun =>
    ({
      chatId,
      policy: { settlesChat: true },
      events: {
        nextSeq: () => (seq += 1),
        emit: (e: WireEvent) => events.push(e as ChatContextEvent),
      },
    }) as unknown as TurnRun;
  return { capture, store, events, announced, run };
}

const turn = (
  over: Partial<TurnCapture> & { model?: string; toolsPrompt?: string } = {},
): TurnCapture => {
  const pieces = over.pieces ?? [{ id: 'agent.tools-guidance', text: guidance }];
  const { model, toolsPrompt, ...rest } = over;
  return {
    options: {
      cwd,
      ...(model !== undefined ? { model } : {}),
      toolsPrompt: toolsPrompt ?? joinAppended(pieces),
    } as unknown as SdkRunOptions,
    pieces,
    toolEdits: {},
    ...rest,
  };
};

describe('emit only on change', () => {
  it('writes one manifest for Codex, and none for a repeat of the same turn', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5' }));
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5' }));
    expect(t.events).toHaveLength(1);
    expect(t.events[0]!.manifest.provider).toBe('codex');
    expect(t.events[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('writes another when what the agent is given changes', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5' }));
    const edited = [{ id: 'agent.tools-guidance', text: 'Edited guidance.' }];
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5', pieces: edited }));
    expect(t.events).toHaveLength(2);
    expect(t.events[1]!.hash).not.toBe(t.events[0]!.hash);
  });

  it('remembers across a restart: a new capture over the same store does not repeat the last one', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5' }));
    const again = new ContextCapture(
      {
        logger: silent,
        now: () => 1,
        chatLog: { recordedHighWater: () => 0 },
        metaStore: { pathFor: (id: string) => join(home, 'chats', id, 'meta.json') },
        harnessConfig: {},
      } as never,
      new ContextStore(join(home, 'context'), silent),
    );
    const events: WireEvent[] = [];
    again.turnStarted(
      {
        chatId: 'c1',
        policy: { settlesChat: true },
        events: { nextSeq: () => 99, emit: (e: WireEvent) => events.push(e) },
      } as unknown as TurnRun,
      turn({ model: 'openai/gpt-5' }),
    );
    expect(events).toHaveLength(0);
  });

  it('a side track (a branch or sidebar turn) writes nothing to the chat', () => {
    const t = setup();
    const side = { ...t.run(), policy: { settlesChat: false } } as unknown as TurnRun;
    t.capture.turnStarted(side, turn({ model: 'openai/gpt-5' }));
    expect(t.events).toHaveLength(0);
  });
});

describe('Claude waits for what Claude Code loaded', () => {
  it('writes nothing at the turn’s start, one manifest when init arrives, none for the same init again', () => {
    const t = setup();
    const run = t.run();
    t.capture.turnStarted(run, turn());
    expect(t.events).toHaveLength(0);
    t.capture.noteMessage(run, INIT_MESSAGE);
    expect(t.events).toHaveLength(1);
    expect(t.events[0]!.manifest.items.some((i) => i.id === 'provider.tools')).toBe(true);
    t.capture.noteMessage(run, INIT_MESSAGE);
    t.capture.turnStarted(t.run(), turn());
    expect(t.events).toHaveLength(1);
  });

  it('ignores messages that are not init', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn());
    t.capture.noteMessage(t.run(), { type: 'assistant' });
    t.capture.noteMessage(t.run(), null);
    expect(t.events).toHaveLength(0);
  });

  it('a start-up message it cannot read is in the manifest as unavailable, with why', () => {
    const t = setup();
    const run = t.run();
    t.capture.turnStarted(run, turn());
    t.capture.noteMessage(run, { type: 'system', subtype: 'init', tools: 'nope' });
    const item = t.events[0]!.manifest.items.find((i) => i.id === 'unavailable.Start-up report');
    expect(item?.error).toContain('init carried no tool list');
  });

  it('reads the files Claude Code loads, and keeps their text by hash', () => {
    const t = setup();
    writeFileSync(join(cwd, 'CLAUDE.md'), '# Project rules');
    const run = t.run();
    t.capture.turnStarted(run, turn());
    t.capture.noteMessage(run, INIT_MESSAGE);
    const item = t.events[0]!.manifest.items.find(
      (i) => i.id === `file.${join(cwd, 'CLAUDE.md')}`,
    )!;
    expect(item).toMatchObject({ grade: 'listed', owner: 'user' });
    expect(t.capture.readText('c1', item.hash!)!.toString('utf8')).toBe('# Project rules');
  });

  it('a file that is there but cannot be read is an item with the error, not a gap', () => {
    const t = setup();
    mkdirSync(join(cwd, 'CLAUDE.md')); // a directory where the file should be
    const run = t.run();
    t.capture.turnStarted(run, turn());
    t.capture.noteMessage(run, INIT_MESSAGE);
    const item = t.events[0]!.manifest.items.find(
      (i) => i.id === `file.${join(cwd, 'CLAUDE.md')}`,
    )!;
    expect(item.grade).toBe('not_visible');
    expect(item.error).toBeTruthy();
  });
});

describe('a failed capture is in the record', () => {
  it('pieces that do not add up to what is sent make a manifest with the error and no items', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5', toolsPrompt: 'something else' }));
    expect(t.events).toHaveLength(1);
    expect(t.events[0]!.manifest.items).toEqual([]);
    expect(t.events[0]!.manifest.error).toContain('do not add up');
  });

  it('is written once: the same failure on the next turn is not a new record', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5', toolsPrompt: 'x' }));
    t.capture.turnStarted(t.run(), turn({ model: 'openai/gpt-5', toolsPrompt: 'x' }));
    expect(t.events).toHaveLength(1);
  });
});

describe('what each provider is sent', () => {
  it('Codex is recorded as sent: the Claude Code-only sentences removed', () => {
    const t = setup();
    t.capture.turnStarted(
      t.run(),
      turn({ model: 'openai/gpt-5', toolsPrompt: toolsPromptForCodex(guidance) }),
    );
    const item = t.events[0]!.manifest.items.find((i) => i.id === 'prompt.agent.tools-guidance')!;
    expect(t.capture.readText('c1', item.hash!)!.toString('utf8')).toBe(
      toolsPromptForCodex(guidance),
    );
  });

  it('ACP marks the pieces not sent and says why', () => {
    const t = setup();
    t.capture.turnStarted(t.run(), turn({ model: 'acp/agent' }));
    const item = t.events[0]!.manifest.items.find((i) => i.id === 'prompt.agent.tools-guidance')!;
    expect(item.kind).toBe('not_sent');
    expect(item.reason).toMatch(/no system prompt/);
  });
});

describe('serving text', () => {
  it('serves only to the chat whose manifest names the hash', () => {
    const t = setup();
    const edited = [{ id: 'agent.tools-guidance', text: 'Edited guidance.' }];
    t.capture.turnStarted(t.run('c1'), turn({ model: 'openai/gpt-5', pieces: edited }));
    const hash = t.events[0]!.manifest.items.find(
      (i) => i.id === 'prompt.agent.tools-guidance',
    )!.hash!;
    expect(t.capture.readText('c1', hash)!.toString('utf8')).toBe(
      toolsPromptForCodex('Edited guidance.'),
    );
    expect(t.capture.readText('c2', hash)).toBeNull();
  });

  it('a forgotten chat’s text is collected', () => {
    const t = setup();
    t.capture.turnStarted(
      t.run(),
      turn({ model: 'openai/gpt-5', pieces: [{ id: 'agent.tools-guidance', text: 'Edited.' }] }),
    );
    expect(t.store.blobCount()).toBeGreaterThan(0);
    t.capture.forget('c1');
    expect(t.store.blobCount()).toBe(0);
  });
});

describe('the goal judge', () => {
  it('records what it was asked, by reference, and serves the render to its chat', () => {
    const t = setup();
    t.capture.judgeAsked('c1', {
      model: 'claude-haiku-5-5',
      strictness: 'review',
      prompt: 'RULE ON THESE GOALS',
      tools: ['Read', 'Grep', 'Glob', 'give_verdict'],
    });
    const [r] = t.store.judgeRulings('c1');
    expect(r).toMatchObject({
      model: 'claude-haiku-5-5',
      tools: ['Read', 'Grep', 'Glob', 'give_verdict'],
      history: { chatId: 'c1', throughSeq: 42 },
    });
    expect(t.capture.readText('c1', r!.promptHash!)!.toString('utf8')).toBe('RULE ON THESE GOALS');
  });

  it('announces the ruling so a goal row can link to it', () => {
    const t = setup();
    t.capture.judgeAsked('c1', { model: 'm', strictness: 'review', prompt: 'p', tools: ['Read'] });
    const [r] = t.store.judgeRulings('c1');
    expect(t.announced).toEqual([
      expect.objectContaining({
        type: 'chat.judge_ruling',
        chatId: 'c1',
        rulingId: r!.id,
        promptHash: r!.promptHash,
        tools: ['Read'],
        history: { chatId: 'c1', throughSeq: 42 },
      }),
    ]);
  });

  it('at trust there is no history file to point at', () => {
    const t = setup();
    t.capture.judgeAsked('c1', {
      model: 'm',
      strictness: 'trust',
      prompt: 'p',
      tools: ['give_verdict'],
    });
    expect(t.store.judgeRulings('c1')[0]!.history).toBeNull();
  });

  it('keeps the last 20 per chat', () => {
    const t = setup();
    for (let i = 0; i < 25; i += 1) {
      t.capture.judgeAsked('c1', {
        model: 'm',
        strictness: 'review',
        prompt: `p${i}`,
        tools: ['Read'],
      });
    }
    expect(t.store.judgeRulings('c1')).toHaveLength(20);
  });
});

describe('what a chat loses', () => {
  it('lists the Patch tools of a group switched off for agents on this host', () => {
    const t = setup();
    const run = t.run();
    t.capture.turnStarted(run, turn());
    t.capture.noteMessage(run, INIT_MESSAGE);
    const item = t.events[0]!.manifest.items.find((i) => i.id === 'tools.native-removals');
    const text = t.capture.readText('c1', item!.hash!)!.toString('utf8');
    expect(text).toContain('patch_set_timer');
  });
});
