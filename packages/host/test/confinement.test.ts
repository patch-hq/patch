import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startUnder, type Start, type StartingChat } from '../src/chat/confinement.js';
import { FolderNotFoundError } from '../src/chat/errors.js';
import type { SdkPermissionMode } from '../src/chatState.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'confine-')));
const own = join(root, 'b');
const beneath = join(own, 'deep', 'er');
const sibling = join(root, 'b2');
mkdirSync(beneath, { recursive: true });
mkdirSync(sibling);
symlinkSync(sibling, join(own, 'way-out'));
symlinkSync(beneath, join(root, 'way-in'));

const chat = (over: Partial<StartingChat> = {}): StartingChat => ({
  chatId: 'parent',
  folder: own,
  model: undefined,
  permissionMode: 'acceptEdits',
  disabledTools: undefined,
  ...over,
});

const actions = ({ needs }: Start): string[] => needs.map((n) => n.request);

describe('startUnder: permission mode', () => {
  it("takes the starting chat's mode when the request names none", () => {
    expect(startUnder(chat(), { kind: 'chat' })).toMatchObject({
      permissionMode: 'acceptEdits',
      needs: [],
    });
  });

  it.each(['plan', 'default', 'acceptEdits'] as SdkPermissionMode[])(
    'starts in %s, no wider than the starting chat, unasked',
    (permissionMode) => {
      expect(startUnder(chat(), { kind: 'chat', permissionMode })).toMatchObject({
        permissionMode,
        needs: [],
      });
    },
  );

  it.each(['auto', 'bypassPermissions'] as SdkPermissionMode[])(
    'needs leave for %s, wider than the starting chat, naming both modes and the work',
    (mode) => {
      const start = startUnder(chat(), { kind: 'chat', permissionMode: mode, prompt: 'go' });
      expect(start.permissionMode).toBe(mode);
      expect(start.needs).toEqual([
        {
          request: 'chat.start',
          subject: { kind: 'chat', folder: own, prompt: 'go', ownMode: 'acceptEdits', mode },
        },
      ]);
    },
  );

  const CLAUDE = 'claude-opus-5-5';
  const CODEX = 'openai/gpt-5.5';
  const GEMINI = 'acp/gemini/default';
  it.each([
    // Codex runs commands and edits in the folder unasked in its asking modes; an ACP agent picks what it asks.
    [CLAUDE, 'default', CODEX, true],
    [CLAUDE, 'acceptEdits', CODEX, true],
    [CLAUDE, 'acceptEdits', GEMINI, true],
    [CODEX, 'default', GEMINI, true],
    [CLAUDE, 'plan', CODEX, false],
    [CLAUDE, 'auto', CODEX, false],
    [CLAUDE, 'bypassPermissions', CODEX, false],
    [CODEX, 'acceptEdits', CODEX, false],
    [CODEX, 'acceptEdits', CLAUDE, false],
  ] as const)('%s in %s starts %s in the same mode; needs leave: %s', (from, mode, to, asks) => {
    const start = startUnder(chat({ model: from, permissionMode: mode }), {
      kind: 'subagent',
      model: to,
    });
    expect(start.permissionMode).toBe(mode);
    expect(actions(start)).toEqual(asks ? ['chat.start'] : []);
  });

  it('fails on a starting chat that carries no mode', () => {
    expect(() => startUnder(chat({ permissionMode: undefined }), { kind: 'subagent' })).toThrow(
      'carries no permission mode',
    );
  });
});

describe('startUnder: a command', () => {
  it.each(['watch', 'job'] as const)(
    'as a %s is wider than plan mode, which runs none unasked',
    (kind) => {
      const start = startUnder(chat({ permissionMode: 'plan' }), { kind, prompt: 'make' });
      expect(start.permissionMode).toBe('default');
      expect(start.needs).toMatchObject([
        {
          request: 'chat.start',
          subject: { ownMode: 'plan', mode: 'default', prompt: 'make' },
        },
      ]);
    },
  );

  it.each(['default', 'acceptEdits', 'auto', 'bypassPermissions'] as SdkPermissionMode[])(
    'starts unasked for a chat in %s',
    (permissionMode) => {
      expect(startUnder(chat({ permissionMode }), { kind: 'watch' }).needs).toEqual([]);
    },
  );

  it.each(['chat', 'subagent'] as const)('a %s still starts from plan', (kind) => {
    expect(startUnder(chat({ permissionMode: 'plan' }), { kind })).toMatchObject({
      permissionMode: 'plan',
      needs: [],
    });
  });
});

describe('startUnder: folder', () => {
  const inFolder = (folder: string | undefined): Start =>
    startUnder(chat(), { kind: 'watch', folder });

  it.each([
    ["the starting chat's when the request names none", undefined, own],
    ['the folder itself', own, own],
    ['one beneath it', beneath, beneath],
    ["a relative one, read from the starting chat's", 'deep/er', beneath],
    ['a symlink that lands beneath, as the folder it lands on', join(root, 'way-in'), beneath],
  ])('is free in %s', (_, asked, folder) => {
    expect(inFolder(asked)).toMatchObject({ folder, pinned: { path: folder }, needs: [] });
  });

  it.each([
    ['a sibling that only shares a prefix', sibling],
    ['a relative path out', '../b2'],
    ['a `..` path out', join(beneath, '..', '..', '..', 'b2')],
    ['a symlink out', join(own, 'way-out')],
  ])('needs leave for %s, naming the real folder', (_, asked) => {
    const start = inFolder(asked);
    expect(start.folder).toBe(sibling);
    expect(start.needs).toMatchObject([
      { request: 'chat.start', subject: { kind: 'watch', folder: sibling } },
    ]);
  });

  it('says a missing folder is missing', () => {
    expect(() => inFolder(join(own, 'nowhere'))).toThrow(FolderNotFoundError);
    expect(() => inFolder(join(root, 'nowhere'))).toThrow(FolderNotFoundError);
  });
});

describe('startUnder: another computer', () => {
  it('needs leave, and passes the folder as named: only that computer can look at it', () => {
    const start = startUnder(chat(), { kind: 'chat', folder: '/somewhere/else', computer: 'd2' });
    expect(start).toEqual({
      permissionMode: 'acceptEdits',
      folder: '/somewhere/else',
      disallowedTools: [],
      needs: [
        {
          request: 'chat.start',
          subject: {
            kind: 'chat',
            folder: '/somewhere/else',
            computer: 'd2',
            mode: 'acceptEdits',
          },
        },
      ],
    });
  });

  it('fails without a folder', () => {
    expect(() => startUnder(chat(), { kind: 'chat', computer: 'd2' })).toThrow('names its folder');
  });
});

describe('startUnder: switched-off tools', () => {
  it('is empty when nothing is switched off', () => {
    expect(startUnder(chat(), { kind: 'subagent' }).disallowedTools).toEqual([]);
  });

  it("joins the chat's own and what the request adds, once each", () => {
    const parent = chat({ disabledTools: ['Bash', 'WebFetch'] });
    expect(
      startUnder(parent, { kind: 'subagent', disallowedTools: ['Edit', 'WebFetch'] })
        .disallowedTools,
    ).toEqual(['Bash', 'WebFetch', 'Edit']);
  });
});

describe('startUnder: hidden, a sub-agent, and several at once', () => {
  it('needs leave to start a hidden chat', () => {
    expect(actions(startUnder(chat(), { kind: 'chat', hidden: true }))).toEqual(['chat.start']);
    expect(actions(startUnder(chat(), { kind: 'chat', hidden: false }))).toEqual([]);
  });

  it('a sub-agent needs leave to start a chat or a sub-agent, and none for a watch', () => {
    const sub = chat({ subagent: { parentChatId: 'grandparent', label: 'a' } });
    expect(startUnder(sub, { kind: 'chat', name: 'n' }).needs).toMatchObject([
      { request: 'chat.start', subject: { kind: 'chat', folder: own, name: 'n' } },
    ]);
    expect(actions(startUnder(sub, { kind: 'subagent' }))).toEqual(['chat.start']);
    expect(actions(startUnder(sub, { kind: 'watch' }))).toEqual([]);
  });

  it('says which model and account a start names, on every card it needs', () => {
    const { needs } = startUnder(chat(), {
      kind: 'chat',
      folder: sibling,
      hidden: true,
      model: 'm',
      preferredAccountId: 'a1',
    });
    expect(needs.map((n) => n.request)).toEqual(['chat.start']);
    for (const { subject } of needs) expect(subject).toMatchObject({ model: 'm', account: 'a1' });
  });

  it('states everything one request needs, for one card', () => {
    const start = startUnder(chat(), {
      kind: 'chat',
      folder: sibling,
      permissionMode: 'bypassPermissions',
      hidden: true,
    });
    expect(actions(start)).toEqual(['chat.start']);
    expect(start.needs[0]?.subject).toMatchObject({
      hidden: true,
      mode: 'bypassPermissions',
      ownMode: 'acceptEdits',
    });
  });
});
