// spec/02 § Task list — the USER half of the task list. The agent's TodoWrite
// list is mirrored onto chat state (covered by todos.test.ts / chatRunner
// tests); these pin what happens when a SURFACE rewrites that list:
// `setTodos` adopts it wholesale and emits chat.state, the chat's next turn
// carries a <system-reminder> telling the agent to adopt it (its own TodoWrite
// state can't be written from out here), and that reminder is one-shot.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import type { TodoItem, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { ChatNotFoundError } from '../src/chat/errors.js';
import { createMetaStore } from '../src/meta.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { chatStateFromMeta } from '../src/chatState.js';
import { buildTodoEditNote } from '../src/todos.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

const LIST: TodoItem[] = [
  { text: 'read the current indexer', status: 'completed' },
  { text: 'rebuild the index', status: 'in_progress' },
];

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-todos-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-todos-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const capturedPrompts: string[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions({
      run: async function* (opts: { prompt: string }) {
        capturedPrompts.push(opts.prompt);
        yield { type: 'assistant' as const, content: 'ok', sessionId: 'S1' };
      },
    }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    sessionProbe: createClaudeSessionProbe({
      sessionStoreRoot: mkdtempSync(join(tmpdir(), 'patch-todos-claude-')),
    }),
  });
  return { daemon, events, folder, capturedPrompts, metaStore };
}

describe('Host setTodos (spec/02 § Task list — surface edits)', () => {
  it('adopts the list wholesale and emits chat.state carrying it', async () => {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;

    daemon.todos.set(chatId, LIST);

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv).toBeDefined();
    expect(stateEv && 'todos' in stateEv && stateEv.todos).toEqual(LIST);
  });

  it('emits an empty list when the user deletes every task', async () => {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.todos.set(chatId, LIST);
    events.length = 0;

    daemon.todos.set(chatId, []);

    const stateEv = asServerSees(events).find((e) => e.type === 'chat.state');
    expect(stateEv && 'todos' in stateEv && stateEv.todos).toEqual([]);
  });

  it("prefixes the chat's next turn with a note naming the edited list", async () => {
    const { daemon, folder, capturedPrompts } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.todos.set(chatId, LIST);

    await daemon.intake.sendInput({ chatId, message: 'carry on', localId: randomUUID() });

    const prompt = capturedPrompts.at(-1) ?? '';
    expect(prompt).toContain('[Note: Todo list updated]');
    expect(prompt).not.toContain('system-reminder');
    expect(prompt).toContain('rebuild the index');
    expect(prompt).toContain('TodoWrite');
    // The user's own words still terminate the prompt — the reminder is a
    // prefix, not a replacement.
    expect(prompt.endsWith('carry on')).toBe(true);
  });

  it('records the note as its own chat.note entry ahead of the user message (spec/04 § Notes to the agent)', async () => {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.todos.set(chatId, LIST);
    events.length = 0;

    await daemon.intake.sendInput({ chatId, message: 'carry on', localId: randomUUID() });

    const userMsg = events.find(
      (e) => e.type === 'chat.message' && 'role' in e && e.role === 'user',
    );
    expect(userMsg).toBeDefined();
    const note = events.find((e) => e.type === 'chat.note');
    expect(note).toMatchObject({
      type: 'chat.note',
      label: 'Todo list updated',
      text: expect.stringContaining('rebuild the index'),
    });
    // Its own entry, ahead of the message it went with; the message is only
    // the user's own words, and nothing rides on it out-of-band.
    expect(note && userMsg && note.seq < (userMsg as { seq: number }).seq).toBe(true);
    expect(userMsg && 'content' in userMsg ? userMsg.content : undefined).toBe('carry on');
  });

  it('sends that reminder once, not on every later turn', async () => {
    const { daemon, folder, capturedPrompts } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.todos.set(chatId, LIST);

    await daemon.intake.sendInput({ chatId, message: 'first', localId: randomUUID() });
    await daemon.intake.sendInput({ chatId, message: 'second', localId: randomUUID() });

    expect(capturedPrompts[0]).toContain('[Note: ');
    expect(capturedPrompts[1]).not.toContain('[Note: ');
    expect(capturedPrompts[1]).toBe('second');
  });

  it('leaves an unedited chat’s turns untouched', async () => {
    const { daemon, folder, capturedPrompts } = setup();
    const chatId = await daemon.spawner.spawn({ folder });

    await daemon.intake.sendInput({ chatId, message: 'hello', localId: randomUUID() });

    expect(capturedPrompts.at(-1)).toBe('hello');
  });

  it('throws ChatNotFoundError for an unknown chat', () => {
    const { daemon } = setup();
    expect(() => daemon.todos.set('nope', LIST)).toThrow(ChatNotFoundError);
  });
});

describe('buildTodoEditNote', () => {
  it('numbers the items with their status and ends with a blank line', () => {
    const block = buildTodoEditNote(LIST, 'person');
    expect(block).toContain('1. [completed] "read the current indexer"');
    expect(block).toContain('2. [in progress] "rebuild the index"');
    expect(block.endsWith('[End note]\n\n')).toBe(true);
  });

  it('says the list was emptied when it is empty', () => {
    expect(buildTodoEditNote([], 'person')).toContain('emptied');
  });

  it("quotes item text so a newline can't break the numbered list", () => {
    const block = buildTodoEditNote([{ text: 'a\nb', status: 'pending' }], 'person');
    expect(block).toContain('1. [pending] "a\\nb"');
  });
});

describe('Task list survives a host restart', () => {
  it('persists a surface-edited list to meta and rehydrates it', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.todos.set(chatId, LIST);
    const meta = metaStore.read(chatId);
    expect(meta?.todos).toEqual(LIST);
    expect(chatStateFromMeta(meta!).todos).toEqual(LIST);
  });

  it('persists a list the user empties', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.todos.set(chatId, LIST);
    daemon.todos.set(chatId, []);
    expect(metaStore.read(chatId)?.todos).toEqual([]);
  });
});
