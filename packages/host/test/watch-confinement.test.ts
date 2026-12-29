// spec/02 § Background work — a watch runs under the same permission decision
// and the same sandbox as a shell command in its chat, or not at all.

import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { buildCanUseTool, watchAskHooks, WATCH_TOOL } from '../src/providers/claude/permissions.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { WatchRefusedError, watchLaunch, type WatchChat } from '../src/watchConfinement.js';
import { withSessions } from './support/sessions.js';

const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'patch-confine-')));

function chat(over: Partial<WatchChat> = {}): WatchChat {
  return {
    sandbox: 'refused-when-on',
    mode: 'default',
    folder: '/work',
    claudeSettings: () => [],
    codex: () => ({ executable: '/opt/codex', home: '/opt/empty' }),
    ...over,
  };
}

describe('watchLaunch', () => {
  it('puts a Codex chat that is not on bypass inside the Codex sandbox on its folder', () => {
    const run = watchLaunch(chat({ sandbox: 'codex' }), 'make test', '/work/sub');
    expect(run.argv.slice(0, 9)).toEqual([
      'env',
      'CODEX_HOME=/opt/empty',
      '/opt/codex',
      'sandbox',
      '-P',
      ':workspace',
      '-C',
      '/work',
      '--',
    ]);
    expect(run.argv.slice(-2)).toEqual(['/work/sub', 'make test']);
  });

  it('runs a Codex bypass chat plainly', () => {
    const run = watchLaunch(chat({ sandbox: 'codex', mode: 'bypassPermissions' }), 'ls', '/work');
    expect(run.argv).toEqual(['sh', '-c', 'ls']);
  });

  it('refuses a Claude chat whose settings turn the sandbox on, even on bypass', () => {
    const file = join(temp(), 'settings.json');
    writeFileSync(file, JSON.stringify({ sandbox: { enabled: true } }));
    expect(() =>
      watchLaunch(chat({ mode: 'bypassPermissions', claudeSettings: () => [file] }), 'ls', '/work'),
    ).toThrow(/sandbox is on/);
  });

  it('lets the higher-precedence settings file turn the sandbox off', () => {
    const dir = temp();
    const [local, user] = [join(dir, 'local.json'), join(dir, 'user.json')];
    writeFileSync(local, JSON.stringify({ sandbox: { enabled: false } }));
    writeFileSync(user, JSON.stringify({ sandbox: { enabled: true } }));
    const run = watchLaunch(chat({ claudeSettings: () => [local, user] }), 'ls', '/work');
    expect(run.argv).toEqual(['sh', '-c', 'ls']);
  });

  it('refuses when a settings file cannot be read as JSON', () => {
    const file = join(temp(), 'settings.json');
    writeFileSync(file, '{');
    expect(() => watchLaunch(chat({ claudeSettings: () => [file] }), 'ls', '/work')).toThrow(
      /unreadable/,
    );
  });
});

describe('a watch on the host', () => {
  it('is refused in a plan-mode chat, and leaves nothing running', async () => {
    const folder = temp();
    mkdirSync(folder, { recursive: true });
    const sdk = createMockSdkBackend();
    sdk.enqueue([{ type: 'result', sessionId: 'sess-A' }]);
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(temp()),
      sdkBackend: withSessions(sdk),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: pino({ level: 'silent' }),
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    await daemon.spawner.spawn({ folder, prompt: 'plan it', permissionMode: 'plan' });
    const mark = join(folder, 'ran');

    const watch = daemon.watches.prepare('chat-1', {
      command: `touch ${mark}`,
      description: 'writes',
      timeoutSec: 60,
    });
    expect(watch.uses.map((u) => u.action)).toEqual(['start.wider-mode']);
    expect(daemon.watches.list('chat-1')).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
  });
});

describe('a watch and the host’s keys', () => {
  it('is refused on bypass when its command reads one, and a restricted chat’s for the rest of the Patch home', async () => {
    const home = temp();
    const folder = temp();
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(createMockSdkBackend()),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: pino({ level: 'silent' }),
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    await daemon.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
    let restricted = false;
    const launch = (command: string) =>
      daemon.watches.confine('chat-1', command, folder, restricted);
    const confine = (command: string) => () => launch(command);
    expect(confine(`cat ${home}/local.key`)).toThrow(WatchRefusedError);
    expect(confine(`cat ${home}/host.json`)).not.toThrow();

    // As a watch a restricted turn started, run again long after it.
    restricted = true;
    expect(confine(`cat ${home}/host.json`)).toThrow(WatchRefusedError);
    const session = `${home}/chats/chat-1/claude/projects/p/s`;
    expect(confine(`cat ${session}/tool-results/out.txt`)).not.toThrow();
    expect(confine(`echo x >> ${session}.jsonl`)).toThrow(WatchRefusedError);
    expect(confine(`cat ${home}/chats/chat-1/claude-restricted/main/out.txt`)).not.toThrow();
    expect(confine(`cat ${home}/chats/chat-1/claude/settings.json`)).toThrow(WatchRefusedError);
    expect(confine(`cat ${home}/chats/chat-1/meta.json`)).toThrow(WatchRefusedError);
    expect(confine('ls')).not.toThrow();

    // Nor does it have the bypass that lets a Codex chat's run outside its sandbox.
    daemon.chatState.require('chat-1').model = 'openai/gpt-5';
    expect(confine('ls')).toThrow('needs bypass permissions');
    restricted = false;
    expect(confine('ls')).not.toThrow();
  });
});

describe('the Claude permission card for a watch', () => {
  const signal = new AbortController().signal;
  const ASK = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };
  const ask = async (
    mode: 'default' | 'acceptEdits' | 'bypassPermissions' | 'auto',
    settings: string[] = [],
  ) =>
    watchAskHooks(
      () => mode,
      () => settings,
    )[0]!.hooks[0]!({} as never, undefined, { signal });

  it('is forced over allow rules in the modes that ask, and only there', async () => {
    for (const mode of ['default', 'acceptEdits'] as const) expect(await ask(mode)).toEqual(ASK);
    for (const mode of ['bypassPermissions', 'auto'] as const) expect(await ask(mode)).toEqual({});
  });

  it('is forced in auto too where a standing rule would let the call past the classifier', async () => {
    const [user, folder] = [join(temp(), 'user.json'), join(temp(), 'folder.json')];
    const allowing = async (...allow: string[]) => {
      writeFileSync(folder, JSON.stringify({ permissions: { allow } }));
      return ask('auto', [join(temp(), 'none.json'), user, folder]);
    };
    writeFileSync(user, JSON.stringify({ permissions: { deny: [WATCH_TOOL] } }));
    for (const rule of [WATCH_TOOL, 'mcp__patch', 'mcp__patch__*', 'mcp__patch__patch_w*']) {
      expect(await allowing('Bash(ls)', rule), rule).toEqual(ASK);
      expect(await ask('bypassPermissions', [folder])).toEqual({});
    }
    // Claude Code skips the last two: an allow rule has to name one server whole.
    const others = ['Bash(*)', 'mcp__patch__patch_wake_me', 'mcp__patch__*_agent', '*', 'mcp__*'];
    expect(await allowing(...others)).toEqual({});
    writeFileSync(folder, '{');
    expect(await ask('auto', [folder])).toEqual(ASK);
  });

  it('is a Bash card showing the command, and approval leaves the tool input alone', async () => {
    const asked: unknown[] = [];
    const canUse = buildCanUseTool(
      async (req) => {
        asked.push(req);
        return { approve: true, sessionAllow: true };
      },
      () => 'default',
    );
    const input = {
      command: 'curl example.com',
      cwd: '/work/sub',
      description: 'poll',
      timeoutSec: 600,
      wakeOnMatch: '^UP',
    };

    const result = await canUse(WATCH_TOOL, input, { signal } as never);

    expect(asked[0]).toEqual({
      tool: 'Bash',
      args: { ...input, rerunOnReboot: true },
      description: 'Watch in the background',
    });
    expect(result).toEqual({ behavior: 'allow', updatedInput: input });
  });
});

describe('whose words a request’s description is', () => {
  it.each([
    ['List files', { command: 'ls', description: 'List files' }, true],
    ['Claude wants to run ls', { command: 'ls', description: 'List files' }, undefined],
    ['Claude wants to run ls', { command: 'ls' }, undefined],
  ])('%s', async (description, input, agentWords) => {
    const asked: { agentWords?: true }[] = [];
    const canUse = buildCanUseTool(
      async (req) => {
        asked.push(req);
        return { approve: true };
      },
      () => 'default',
    );
    await canUse('Bash', input, { signal: new AbortController().signal, description } as never);
    expect(asked[0]!.agentWords).toBe(agentWords);
  });
});
