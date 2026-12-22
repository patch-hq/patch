import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PERMISSION_MODES_BY_CONFINEMENT,
  StartRefused,
  mayReach,
  startUnder,
  type StartingChat,
} from '../src/chat/confinement.js';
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
  permissionMode: 'acceptEdits',
  disabledTools: undefined,
  ...over,
});

const refusal = (run: () => unknown): StartRefused => {
  try {
    run();
  } catch (err) {
    if (err instanceof StartRefused) return err;
    throw err;
  }
  throw new Error('nothing was refused');
};

describe('startUnder: permission mode', () => {
  it('orders every mode Patch offers, most confined first', () => {
    expect(PERMISSION_MODES_BY_CONFINEMENT).toEqual([
      'plan',
      'default',
      'acceptEdits',
      'auto',
      'bypassPermissions',
    ]);
  });

  it("takes the starting chat's mode when the request names none", () => {
    expect(startUnder('patch_spawn', chat(), {}, false).permissionMode).toBe('acceptEdits');
  });

  it.each(['plan', 'default', 'acceptEdits'] as SdkPermissionMode[])(
    'grants %s, no wider than the starting chat',
    (mode) => {
      expect(
        startUnder('patch_spawn', chat(), { permissionMode: mode }, false).permissionMode,
      ).toBe(mode);
    },
  );

  it.each(['auto', 'bypassPermissions'] as SdkPermissionMode[])(
    'refuses %s, wider than the starting chat, whatever the switch says',
    (mode) => {
      const err = refusal(() => startUnder('patch_spawn', chat(), { permissionMode: mode }, true));
      expect(err).toMatchObject({ status: 403, code: 'start_exceeds_parent' });
      expect(err.message).toContain('patch_spawn');
      expect(err.message).toContain(`'${mode}'`);
    },
  );

  it('fails on a starting chat that carries no mode', () => {
    expect(() => startUnder('patch_agent', chat({ permissionMode: undefined }), {}, false)).toThrow(
      'carries no permission mode',
    );
  });
});

describe('startUnder: a watch', () => {
  it('is refused to a chat in plan mode, which runs no command', () => {
    const refused = refusal(() =>
      startUnder('patch_watch', chat({ permissionMode: 'plan' }), {}, true),
    );
    expect(refused).toMatchObject({ status: 403, code: 'start_exceeds_parent' });
    expect(refused.message).toContain("'plan'");
  });

  it.each(['default', 'acceptEdits', 'auto', 'bypassPermissions'] as SdkPermissionMode[])(
    'starts for a chat in %s',
    (permissionMode) => {
      expect(startUnder('patch_watch', chat({ permissionMode }), {}, false).folder).toBe(own);
    },
  );

  it.each(['patch_spawn', 'patch_agent'] as const)('%s still starts from plan', (action) => {
    expect(startUnder(action, chat({ permissionMode: 'plan' }), {}, false).permissionMode).toBe(
      'plan',
    );
  });
});

describe('startUnder: folder', () => {
  const folderOf = (folder: string | undefined, allowed = false): string =>
    startUnder('patch_watch', chat(), { folder }, allowed).folder;

  it("is the starting chat's folder when the request names none", () => {
    expect(folderOf(undefined)).toBe(own);
  });

  it('grants the folder itself and one beneath it', () => {
    expect(folderOf(own)).toBe(own);
    expect(folderOf(beneath)).toBe(beneath);
  });

  it("reads a relative folder from the starting chat's", () => {
    expect(folderOf('deep/er')).toBe(beneath);
    expect(refusal(() => folderOf('..')).code).toBe('agents_control_chats_off');
  });

  it('grants a symlink that lands beneath, as the folder it lands on', () => {
    expect(folderOf(join(root, 'way-in'))).toBe(beneath);
  });

  it('refuses a sibling that only shares a prefix', () => {
    expect(refusal(() => folderOf(sibling)).code).toBe('agents_control_chats_off');
  });

  it('refuses a `..` path and a symlink that leave the folder', () => {
    expect(refusal(() => folderOf(join(beneath, '..', '..', '..', 'b2'))).code).toBe(
      'agents_control_chats_off',
    );
    expect(refusal(() => folderOf(join(own, 'way-out'))).code).toBe('agents_control_chats_off');
  });

  it('names the action and the setting a person turns on', () => {
    const err = refusal(() => folderOf(sibling));
    expect(err.status).toBe(403);
    expect(err.message).toContain('patch_watch');
    expect(err.message).toContain('needs a person to turn on Settings → Agent');
  });

  it('grants a folder outside once the switch is on', () => {
    expect(folderOf(sibling, true)).toBe(sibling);
    expect(folderOf(join(own, 'way-out'), true)).toBe(sibling);
  });

  it('says a missing folder is missing, switch or no switch', () => {
    expect(() => folderOf(join(own, 'nowhere'))).toThrow(FolderNotFoundError);
    expect(() => folderOf(join(root, 'nowhere'), true)).toThrow(FolderNotFoundError);
  });
});

describe('startUnder: another computer', () => {
  it("passes the folder as named and leaves the switch to the server, still under the chat's mode", () => {
    const request = { folder: '/somewhere/else', onAnotherHost: true };
    expect(startUnder('patch_spawn', chat(), request, false)).toEqual({
      permissionMode: 'acceptEdits',
      folder: '/somewhere/else',
      disallowedTools: [],
    });
    expect(
      refusal(() => startUnder('patch_spawn', chat(), { ...request, permissionMode: 'auto' }, true))
        .code,
    ).toBe('start_exceeds_parent');
  });

  it('fails without a folder', () => {
    expect(() => startUnder('patch_spawn', chat(), { onAnotherHost: true }, true)).toThrow(
      'names its folder',
    );
  });
});

describe('startUnder: switched-off tools', () => {
  it('is empty when nothing is switched off', () => {
    expect(startUnder('patch_agent', chat(), {}, false).disallowedTools).toEqual([]);
  });

  it("joins the chat's own, what was withheld from it, and what the request adds, once each", () => {
    const parent = chat({
      disabledTools: ['Bash', 'mcp__patch__patch_notify'],
      subagent: { parentChatId: 'grandparent', label: 'a', disallowedTools: ['WebFetch', 'Bash'] },
    });
    expect(
      startUnder('patch_agent', parent, { disallowedTools: ['Edit', 'WebFetch'] }, false)
        .disallowedTools,
    ).toEqual(['Bash', 'mcp__patch__patch_notify', 'WebFetch', 'Edit']);
  });
});

describe('startUnder: hidden', () => {
  it('refuses a hidden start, whatever the switch says', () => {
    const err = refusal(() => startUnder('patch_spawn', chat(), { hidden: true }, true));
    expect(err).toMatchObject({ status: 403, code: 'start_exceeds_parent' });
    expect(err.message).toContain('patch_spawn');
  });

  it('grants a start that is not hidden', () => {
    expect(startUnder('patch_spawn', chat(), { hidden: false }, false).folder).toBe(own);
  });
});

describe('mayReach', () => {
  const chats = new Map(
    [
      { chatId: 'parent' },
      { chatId: 'me', spawnedByChatId: 'parent' },
      { chatId: 'child', spawnedByChatId: 'me' },
      { chatId: 'sub', subagent: { parentChatId: 'me', label: 's' } },
      { chatId: 'grandchild', spawnedByChatId: 'child' },
      { chatId: 'stranger' },
    ].map((c) => [c.chatId, c]),
  );
  const reach = (from: string, to: string, switchOn = false): boolean =>
    mayReach(from, to, chats, switchOn);

  it('reaches itself, what it started and what started it, one step each way', () => {
    for (const to of ['me', 'parent', 'child', 'sub']) expect(reach('me', to)).toBe(true);
    expect(reach('sub', 'me')).toBe(true);
  });

  it('reaches no other chat: a stranger, a sibling, a grandchild, or one this host does not hold', () => {
    for (const [from, to] of [
      ['me', 'stranger'],
      ['child', 'sub'],
      ['me', 'grandchild'],
      ['parent', 'child'],
      ['me', 'elsewhere'],
      ['elsewhere', 'me'],
    ] as const) {
      expect(reach(from, to)).toBe(false);
    }
  });

  it('reaches any chat once the switch is on', () => {
    expect(reach('me', 'stranger', true)).toBe(true);
    expect(reach('me', 'elsewhere', true)).toBe(true);
  });

  it('reads the two chats named and no others', () => {
    const read: string[] = [];
    mayReach('me', 'stranger', { get: (id) => (read.push(id), chats.get(id)) }, false);
    expect(read.sort()).toEqual(['me', 'stranger']);
  });
});
