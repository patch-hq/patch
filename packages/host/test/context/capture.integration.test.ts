// A turn on the mock Claude process yields a manifest (BUILD-PLAN part 3B): what Patch built is exact,
// what Claude Code reported at start-up is listed, a capture that fails is in the record, and an unedited
// default stores no text.

import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatContextEvent, WireEvent } from '@patch/wire';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Daemon } from '../../src/chatRunner.js';
import { joinAppended } from '../../src/chat/appendedPrompt.js';
import { createMetaStore } from '../../src/meta.js';
import { createMockSdkBackend } from '../../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../../src/testingAccountService.js';
import { editPrompts, resetPrompts } from '../helpers/promptEdits.js';
import { INIT_MESSAGE } from './fixtures.js';
import { withSessions } from '../support/sessions.js';

const silent = pino({ level: 'silent' });
const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
const dir = (prefix: string): string => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
const guidance = PROMPT_CATALOGUE.get('agent.tools-guidance').default;

let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = { CLAUDE_CONFIG_DIR: process.env['CLAUDE_CONFIG_DIR'], HOME: process.env['HOME'] };
  // The user's real CLAUDE.md, memory and skills must not leak into a test's manifest.
  const home = dir('patch-ctx-home-');
  process.env['HOME'] = home;
  process.env['CLAUDE_CONFIG_DIR'] = join(home, '.claude');
});
afterEach(() => {
  resetPrompts();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function setup() {
  const home = dir('patch-ctx-patch-');
  const folder = dir('patch-ctx-folder-');
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  const ids = ['c1', 'c2'];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => ids.shift()!,
  });
  daemon.folderTrust.trust(folder);
  const contexts = (): ChatContextEvent[] =>
    events.filter((e): e is ChatContextEvent => e.type === 'chat.context');
  return { daemon, sdk, events, folder, contexts };
}

let n = 0;
async function turn(t: ReturnType<typeof setup>, chatId: string, withInit = true): Promise<void> {
  n += 1;
  t.sdk.enqueue([
    ...(withInit ? [{ type: 'system' as const, raw: INIT_MESSAGE }] : []),
    { type: 'assistant', content: `reply ${n}`, sessionId: 'native' },
  ]);
  await t.daemon.intake.sendInput({ chatId, message: `msg ${n}`, localId: `L${n}` });
  await tick();
}

describe('a turn on the mock Claude process', () => {
  it('yields a manifest once Claude Code has reported what it loaded', async () => {
    const t = setup();
    const chat = await t.daemon.spawner.spawn({ folder: t.folder });
    await turn(t, chat);
    expect(t.contexts()).toHaveLength(1);
    const { manifest, hash, chatId } = t.contexts()[0]!;
    expect(chatId).toBe(chat);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.provider).toBe('claude');
    expect(manifest.error).toBeUndefined();
    const grade = (id: string) => manifest.items.find((i) => i.id === id)?.grade;
    expect(grade('prompt.agent.tools-guidance')).toBe('exact');
    expect(grade('provider.tools')).toBe('listed');
    expect(grade('provider.preset')).toBe('not_visible');
    expect(grade('mcp.docs')).toBe('listed'); // Claude Code loaded it; the mock host passed no servers
  });

  it('records the pieces the provider was sent: their join is the string it received', async () => {
    const t = setup();
    const chat = await t.daemon.spawner.spawn({ folder: t.folder });
    editPrompts({
      'agent.tools-guidance': 'TOOLS',
      'agent.manager-prompt': 'You are the Manager.',
    });
    await turn(t, chat);
    const sent = t.sdk.lastOptions()?.toolsPrompt;
    expect(sent).toBe(joinAppended(t.daemon.appendedPromptFor(chat)));
    const kept = t
      .contexts()[0]!
      .manifest.items.filter((i) => i.kind === 'patch_prompt' && i.promptId?.startsWith('agent.'))
      .map((i) => i.promptId);
    expect(kept).toEqual(['agent.tools-guidance']);
    const hash = t
      .contexts()[0]!
      .manifest.items.find((i) => i.promptId === 'agent.tools-guidance')!.hash!;
    expect(t.daemon.readContextBlob(chat, hash)!.bytes.toString('utf8')).toBe('TOOLS');
  });

  it('an unedited default stores no text: the item names the catalogue entry and nothing is kept', async () => {
    const t = setup();
    const chat = await t.daemon.spawner.spawn({ folder: t.folder });
    await turn(t, chat);
    const item = t
      .contexts()[0]!
      .manifest.items.find((i) => i.id === 'prompt.agent.tools-guidance')!;
    expect(item.promptId).toBe('agent.tools-guidance');
    expect(item.hash).toBeUndefined();
    expect(item.bytes).toBe(Buffer.byteLength(guidance, 'utf8'));
    for (const i of t.contexts()[0]!.manifest.items) {
      if (i.hash === undefined) continue;
      expect(t.daemon.readContextBlob(chat, i.hash)!.bytes.toString('utf8')).not.toBe(guidance);
    }
  });

  it('writes a new manifest only when something changed', async () => {
    const t = setup();
    const chat = await t.daemon.spawner.spawn({ folder: t.folder });
    await turn(t, chat);
    await turn(t, chat);
    expect(t.contexts()).toHaveLength(1);
    editPrompts({ 'agent.tools-guidance': 'Edited guidance.' });
    await turn(t, chat);
    expect(t.contexts()).toHaveLength(2);
    expect(t.contexts()[1]!.seq).toBeGreaterThan(t.contexts()[0]!.seq);
  });

  it('a file that is there but cannot be read is in the manifest with its error, and the turn still runs', async () => {
    const t = setup();
    mkdirSync(join(t.folder, 'CLAUDE.md')); // a directory where the file should be
    const chat = await t.daemon.spawner.spawn({ folder: t.folder });
    await turn(t, chat);
    const item = t
      .contexts()[0]!
      .manifest.items.find((i) => i.id === `file.${join(t.folder, 'CLAUDE.md')}`)!;
    expect(item.grade).toBe('not_visible');
    expect(item.error).toBeTruthy();
    expect(t.events.some((e) => e.type === 'chat.message' && e.role === 'assistant')).toBe(true);
  });

  it('a start-up message that cannot be read is an unavailable item, never an empty success', async () => {
    const t = setup();
    const chat = await t.daemon.spawner.spawn({ folder: t.folder });
    t.sdk.enqueue([
      { type: 'system', raw: { type: 'system', subtype: 'init' } },
      { type: 'assistant', content: 'ok', sessionId: 'native' },
    ]);
    await t.daemon.intake.sendInput({ chatId: chat, message: 'hi', localId: 'L0' });
    await tick();
    const item = t
      .contexts()[0]!
      .manifest.items.find((i) => i.id === 'unavailable.Start-up report');
    expect(item?.error).toContain('init carried no tool list');
  });

  it('serves a hash only to the chat that holds it, and nothing for one it does not', async () => {
    const t = setup();
    editPrompts({ 'agent.tools-guidance': 'TOOLS' });
    const a = await t.daemon.spawner.spawn({ folder: t.folder });
    const b = await t.daemon.spawner.spawn({ folder: t.folder });
    await turn(t, a);
    const hash = t
      .contexts()[0]!
      .manifest.items.find((i) => i.promptId === 'agent.tools-guidance')!.hash!;
    expect(t.daemon.readContextBlob(a, hash)).not.toBeNull();
    expect(t.daemon.readContextBlob(b, hash)).toBeNull();
    expect(t.daemon.readContextBlob(a, 'f'.repeat(64))).toBeNull();
  });
});
