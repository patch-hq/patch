// "Let this chat run commands" lasts as it says: for every tool of that family and that chat, through a restart,
// until it is undone. One given on an ordinary turn does not count in one outside content started, and one given there
// counts in both (spec/10 § Asking a person).

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import type { ChatPermissionRequestEvent, WireEvent } from '@patch/wire';
import { SCREEN_CONTROL_TOOL } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { Family } from '../src/permission/access.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.shutdown();
});

function host(home: string, events: WireEvent[]) {
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => void events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    permissionModeDefault: 'default',
  });
  daemons.push(d);
  return d;
}

const ask = (d: Daemon, chatId: string, tool = 'Bash') =>
  d.permissions.request(chatId, tool, { command: 'ls' }, 'List');
const card = (d: Daemon, chatId: string): ChatPermissionRequestEvent =>
  d.permissions.requestsFor(chatId)[0]!;

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'patch-levels-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-levels-folder-')));
  const events: WireEvent[] = [];
  const d = host(home, events);
  const chatId = await d.spawner.spawn({ folder });
  return { home, events, d, chatId };
}

/** The person allows the open card at the chat level. */
const allowChat = (d: Daemon, chatId: string): void =>
  d.permissions.respond({
    requestId: card(d, chatId).requestId,
    decision: 'approve',
    level: 'chat',
    fromApp: true,
  });

describe('a request allowed for the chat', () => {
  it('offers the levels its group can be allowed at, and the words of the request', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    expect(card(d, chatId).request.access).toMatchObject({
      request: 'command.run',
      group: 'files',
    });
    expect(card(d, chatId).request.levels?.map((l) => l.level)).toEqual(['chat']);
  });

  it('refuses a level the request was not offered, and leaves the card open', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId, 'mcp__linear__create_issue');
    expect(card(d, chatId).request.levels).toEqual([]);
    expect(() => allowChat(d, chatId)).toThrow(/not offered/);
    expect(d.permissions.hasPending(chatId)).toBe(true);
    expect(d.permissions.levels.has(chatId, 'tool.use:id-linear-1', false)).toBe(false);
    // The same card allowed once, with no level, is answered.
    d.permissions.respond({
      requestId: card(d, chatId).requestId,
      decision: 'approve',
      fromApp: true,
    });
    expect(d.permissions.hasPending(chatId)).toBe(false);
  });

  it('refuses the wider level on a card that offers only this chat', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    expect(() =>
      d.permissions.respond({
        requestId: card(d, chatId).requestId,
        decision: 'approve',
        level: 'all-agents',
        fromApp: true,
      }),
    ).toThrow(/not offered/);
    expect(d.permissions.hasPending(chatId)).toBe(true);
  });

  it('is not asked again for a tool of that family, and is for any other', async () => {
    const { d, chatId } = await start();
    const first = ask(d, chatId);
    allowChat(d, chatId);
    expect(await first).toMatchObject({ approve: true });
    expect(await ask(d, chatId)).toMatchObject({ approve: true, by: 'user' });
    expect(d.permissions.hasPending(chatId)).toBe(false);
    void ask(d, chatId, 'Write');
    expect(d.permissions.hasPending(chatId)).toBe(true);
  });

  it('is echoed with the level that was chosen', async () => {
    const { d, chatId, events } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'chat.permission_response', level: 'chat', approve: true }),
    );
  });

  it('lasts through a restart, and not for another chat', async () => {
    const { home, d, chatId } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    const again = host(home, []);
    again.startup.hydrate();
    expect(await ask(again, chatId)).toMatchObject({ approve: true });
    expect(again.permissions.levels.has('another-chat', 'command.run', false)).toBe(false);
  });

  it('ends when the person undoes it by the request that granted it, through a restart too', async () => {
    const { home, d, chatId } = await start();
    void ask(d, chatId);
    const { requestId } = card(d, chatId);
    allowChat(d, chatId);
    d.permissions.levels.undo(chatId, 'another-request');
    expect(d.permissions.levels.has(chatId, 'command.run', false)).toBe(true);
    d.permissions.levels.undo(chatId, requestId);
    const again = host(home, []);
    again.startup.hydrate();
    void ask(again, chatId);
    expect(again.permissions.hasPending(chatId)).toBe(true);
  });

  it('is not used by a turn that outside content started', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    d.permissionMode.forRestrictedCaller(chatId, async () => {
      void ask(d, chatId);
    });
    expect(d.permissions.hasPending(chatId)).toBe(true);
  });
});

/** Whether a fresh call of `tool` is let through, or put to the person. */
async function letThrough(
  d: Daemon,
  chatId: string,
  tool: string,
  family?: Family,
): Promise<boolean> {
  const asked = d.permissions.request(chatId, tool, { command: 'ls' }, 'x', undefined, undefined, {
    ...(family ? { family } : {}),
  });
  if (!d.permissions.hasPending(chatId)) return (await asked).approve;
  d.permissions.respond({
    requestId: card(d, chatId).requestId,
    decision: 'deny',
    fromApp: true,
  });
  await asked;
  return false;
}

describe('what a level covers is exactly what its words say', () => {
  const FAMILIES: Array<[words: string, allowed: string, covered: string[], outside: string[]]> = [
    [
      'Let this chat run commands',
      'Bash',
      ['Bash', 'BashOutput', 'KillShell', 'shell', 'commandExecution'],
      ['Edit', 'Write', 'WebFetch', 'mcp__linear__create_issue', 'Read'],
    ],
    [
      'Let this chat change files',
      'Write',
      ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'fileChange'],
      ['Bash', 'WebFetch', 'mcp__files__write_file', 'Read'],
    ],
    [
      'Let this chat open web pages',
      'WebFetch',
      ['WebFetch', 'WebSearch'],
      ['Bash', 'Edit', 'mcp__linear__create_issue'],
    ],
  ];

  it.each(FAMILIES)(
    '"%s" covers its whole family and nothing outside it',
    async (words, allowed, covered, outside) => {
      const { d, chatId } = await start();
      void ask(d, chatId, allowed);
      expect(card(d, chatId).request.levels?.find((l) => l.level === 'chat')).toMatchObject({
        label: words,
      });
      allowChat(d, chatId);
      for (const tool of covered) expect(await letThrough(d, chatId, tool), tool).toBe(true);
      for (const tool of outside) expect(await letThrough(d, chatId, tool), tool).toBe(false);
    },
  );

  it('says what it granted in the same words once allowed', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    expect(card(d, chatId).request.levels?.find((l) => l.level === 'chat')?.done).toBe(
      'This chat can run commands',
    );
  });

  it('covers a provider’s tool by what the provider says it is, whatever the agent calls it', async () => {
    const { d, chatId } = await start();
    const first = d.permissions.request(
      chatId,
      'Codex: Run the linter',
      {},
      'x',
      undefined,
      undefined,
      {
        family: 'command.run',
      },
    );
    expect(card(d, chatId).request.levels?.find((l) => l.level === 'chat')?.label).toBe(
      'Let this chat run commands',
    );
    allowChat(d, chatId);
    await first;
    expect(await letThrough(d, chatId, 'Bash')).toBe(true);
    expect(await letThrough(d, chatId, 'Codex: Something else', 'command.run')).toBe(true);
    expect(await letThrough(d, chatId, 'Codex: Something else')).toBe(false);
  });

  describe('a connected tool', () => {
    const identities: Record<string, string> = { linear: 'id-linear-1', other: 'id-other' };

    async function connected() {
      const made = await start();
      made.d.mcpIdentity = (_chat, server) => identities[server];
      return made;
    }

    it('is the whole server by its identity, in the name a person knows it by', async () => {
      const { d, chatId } = await connected();
      void ask(d, chatId, 'mcp__linear__create_issue');
      expect(card(d, chatId).request.levels?.find((l) => l.level === 'chat')).toMatchObject({
        label: 'Let this chat use Linear',
        done: 'This chat can use Linear',
      });
      allowChat(d, chatId);
      expect(await letThrough(d, chatId, 'mcp__linear__create_issue')).toBe(true);
      expect(await letThrough(d, chatId, 'mcp__linear__list_issues')).toBe(true);
      expect(await letThrough(d, chatId, 'mcp__other__create_issue')).toBe(false);
      expect(await letThrough(d, chatId, 'Bash')).toBe(false);
    });

    it('is not covered by another server that has the same name', async () => {
      const { d, chatId } = await connected();
      void ask(d, chatId, 'mcp__linear__create_issue');
      allowChat(d, chatId);
      identities['linear'] = 'id-linear-2';
      try {
        expect(await letThrough(d, chatId, 'mcp__linear__create_issue')).toBe(false);
      } finally {
        identities['linear'] = 'id-linear-1';
      }
      expect(await letThrough(d, chatId, 'mcp__linear__create_issue')).toBe(true);
    });

    it('offers no level where the host cannot say which server it is', async () => {
      const { d, chatId } = await start();
      void ask(d, chatId, 'mcp__linear__create_issue');
      expect(card(d, chatId).request.levels).toEqual([]);
    });

    it('lasts through a restart, and ends when undone', async () => {
      const { home, d, chatId } = await connected();
      void ask(d, chatId, 'mcp__linear__create_issue');
      const { requestId } = card(d, chatId);
      allowChat(d, chatId);
      const again = host(home, []);
      again.mcpIdentity = (_chat, server) => identities[server];
      again.startup.hydrate();
      expect(await letThrough(again, chatId, 'mcp__linear__list_issues')).toBe(true);
      again.permissions.levels.undo(chatId, requestId);
      const third = host(home, []);
      third.mcpIdentity = (_chat, server) => identities[server];
      third.startup.hydrate();
      expect(await letThrough(third, chatId, 'mcp__linear__list_issues')).toBe(false);
    });
  });

  it('undoing a family takes back all of it, and no other', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    const bash = card(d, chatId).requestId;
    allowChat(d, chatId);
    void ask(d, chatId, 'Edit');
    const edit = card(d, chatId).requestId;
    allowChat(d, chatId);
    d.permissions.levels.undo(chatId, bash);
    expect(await letThrough(d, chatId, 'shell')).toBe(false);
    expect(await letThrough(d, chatId, 'Write')).toBe(true);
    d.permissions.levels.undo(chatId, edit);
    expect(await letThrough(d, chatId, 'Write')).toBe(false);
  });
});

describe('a screen card allowed for all agents', () => {
  it('is the computer’s own mode: the answer carries the session allow the screen gate turns into it', async () => {
    const { d, chatId } = await start();
    const asked = d.permissions.request(chatId, SCREEN_CONTROL_TOOL, {}, 'Use the screen');
    expect(card(d, chatId).request.access).toMatchObject({
      request: 'screen.use',
      group: 'screen',
    });
    expect(card(d, chatId).request.levels?.map((l) => l.level)).toEqual(['chat', 'all-agents']);
    d.permissions.respond({
      requestId: card(d, chatId).requestId,
      decision: 'approve',
      level: 'all-agents',
      fromApp: true,
    });
    expect(await asked).toMatchObject({ approve: true, sessionAllow: true });
  });

  it('is not the computer’s mode when only this chat was allowed', async () => {
    const { d, chatId } = await start();
    const asked = d.permissions.request(chatId, SCREEN_CONTROL_TOOL, {}, 'Use the screen');
    d.permissions.respond({
      requestId: card(d, chatId).requestId,
      decision: 'approve',
      level: 'chat',
      fromApp: true,
    });
    expect(await asked).not.toHaveProperty('sessionAllow');
  });

  it('given on an ordinary turn does not count in a restricted one, and one given there does', async () => {
    const { d, chatId } = await start();
    void ask(d, chatId);
    allowChat(d, chatId);
    const branch = d.events.branchIdFor(chatId);
    d.permissionMode.forTurn(chatId, undefined, '', branch, true);
    void ask(d, chatId);
    expect(d.permissions.hasPending(chatId)).toBe(true);
    allowChat(d, chatId);
    expect(await ask(d, chatId)).toMatchObject({ approve: true, by: 'user' });
    d.permissionMode.forTurn(chatId, undefined, '', branch, false);
    expect(await ask(d, chatId)).toMatchObject({ approve: true, by: 'user' });
  });
});
