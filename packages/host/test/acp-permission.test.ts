// What an ACP agent may do unasked (spec/02 § Provider adapters): under accept edits, edits that really land in
// the chat's folder, and nothing else; and what the user allowed for the session.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerPermission, type AcpPermissionMode } from '../src/providers/acp/permission.js';

type Call = Partial<RequestPermissionRequest['toolCall']>;

describe('an ACP agent under accept edits', () => {
  let root: string;
  let folder: string;
  let outside: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'acp-permission-'));
    folder = join(root, 'work');
    outside = join(root, 'elsewhere');
    mkdirSync(join(folder, 'src'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(folder, 'a.txt'), 'a');
    writeFileSync(join(outside, 'b.txt'), 'b');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  describe('and the files this computer acts on', () => {
    let home: string;
    beforeEach(() => {
      home = join(root, '.patch');
      mkdirSync(home);
      writeFileSync(join(home, 'host.json'), '{}');
      vi.stubEnv('PATCH_HOME', home);
    });
    afterEach(() => vi.unstubAllEnvs());

    /** What becomes of `call` where nobody is asked anything. */
    async function runs(call: Call) {
      const { outcome } = await answerPermission({
        req: {
          sessionId: 's',
          toolCall: { toolCallId: 't', title: 'Writing', ...call },
          options: [
            { optionId: 'yes', kind: 'allow_once', name: 'Allow' },
            { optionId: 'no', kind: 'reject_once', name: 'Reject' },
          ],
        },
        label: 'Agent',
        mode: 'bypassPermissions',
        cwd: folder,
        translator: undefined,
        push: () => {},
        ask: undefined,
        open: new Set(),
        allowed: new Set<string>(),
      });
      return outcome.outcome === 'selected' && outcome.optionId === 'yes';
    }

    it.each(['edit', 'delete', 'move', 'other', undefined] as const)(
      'are not changed by a call of kind %s, however it is worded',
      async (kind) => {
        const file = join(home, 'host.json');
        expect(await runs({ kind, locations: at(file) })).toBe(false);
        expect(await runs({ kind, rawInput: { file_path: ` ${file}` } })).toBe(false);
        const content = [{ type: 'diff' as const, path: file, newText: 'x' }];
        expect(await runs({ kind, content })).toBe(false);
        expect(await runs({ kind, locations: at(join(folder, 'a.txt')) })).toBe(true);
      },
    );

    it.each(['Grep', 'Glob', 'apply_patch', 'AskUserQuestion', 'Read'])(
      'are judged when the call is titled %s',
      async (title) => {
        const key = join(home, 'local.key');
        expect(await runs({ title, kind: 'read', rawInput: { path: key } })).toBe(false);
        expect(await runs({ title, kind: 'read', locations: at(key) })).toBe(false);
        expect(await runs({ title, kind: 'read', locations: at(join(home, 'host.json')) })).toBe(
          true,
        );
      },
    );

    it('are not searched, by a folder above them either', async () => {
      expect(await runs({ kind: 'search', locations: at(home) })).toBe(false);
      expect(await runs({ kind: 'search', rawInput: { dir_path: '..' } })).toBe(false);
      expect(await runs({ kind: 'search', rawInput: { pattern: 'x' } })).toBe(true);
    });
  });

  /** Whether the person was asked about `call`. They say no, so what runs is what nobody was asked about. */
  async function asks(call: Call, cwd = folder, mode: AcpPermissionMode = 'acceptEdits') {
    let asked = false;
    const answer = await answerPermission({
      req: {
        sessionId: 's',
        toolCall: { toolCallId: 't', title: 'change', ...call },
        options: [
          { optionId: 'yes', kind: 'allow_once', name: 'Allow' },
          { optionId: 'no', kind: 'reject_once', name: 'Reject' },
        ],
      },
      label: 'Agent',
      mode,
      cwd,
      translator: undefined,
      push: () => {},
      ask: async () => {
        asked = true;
        return { approve: false };
      },
      open: new Set(),
      allowed: new Set<string>(),
    });
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: asked ? 'no' : 'yes' } });
    return asked;
  }
  const at = (...paths: string[]) => paths.map((path) => ({ path }));

  it.each(['edit', 'delete'] as const)('%s: free in the folder, asked outside', async (kind) => {
    const on = (...paths: string[]) => asks({ kind, locations: at(...paths) });
    expect(await on(join(folder, 'a.txt'))).toBe(false);
    expect(await on(join(folder, 'new/deep/c.txt'))).toBe(false);
    expect(await on(join(outside, 'b.txt'))).toBe(true);
    expect(await on(join(outside, 'new/c.txt'))).toBe(true);
    expect(await on(`${folder}/../elsewhere/b.txt`)).toBe(true);
    expect(await on(`${folder}-too/b.txt`)).toBe(true);
    expect(await on(join(folder, 'a.txt'), join(outside, 'b.txt'))).toBe(true);
  });

  it('a link in the folder is where it leads, also when nothing is there yet', async () => {
    symlinkSync(outside, join(folder, 'dir'));
    symlinkSync(join(outside, 'b.txt'), join(folder, 'file'));
    symlinkSync('../elsewhere/not-yet', join(folder, 'dangling'));
    for (const name of ['dir/b.txt', 'dir/new.txt', 'file', 'dangling']) {
      expect(await asks({ kind: 'edit', locations: at(join(folder, name)) }), name).toBe(true);
    }
  });

  it('a link that leads to itself does not hang the answer', async () => {
    symlinkSync(join(folder, 'loop'), join(folder, 'loop'));
    expect(await asks({ kind: 'edit', locations: at(join(folder, 'loop')) })).toBe(false);
  });

  it('a link outside is outside wherever it leads; a folder reached by a link is itself', async () => {
    symlinkSync(join(folder, 'a.txt'), join(outside, 'into'));
    symlinkSync(folder, join(root, 'alias'));
    expect(await asks({ kind: 'delete', locations: at(join(outside, 'into')) })).toBe(true);
    const locations = at(join(root, 'alias', 'a.txt'));
    expect(await asks({ kind: 'edit', locations }, join(root, 'alias'))).toBe(false);
  });

  it('a move is asked about unless both its ends are given and inside', async () => {
    const [from, to] = [join(folder, 'a.txt'), join(folder, 'src/a.txt')];
    expect(await asks({ kind: 'move', locations: at(from, to) })).toBe(false);
    expect(await asks({ kind: 'move', locations: at(from) })).toBe(true);
    expect(await asks({ kind: 'move', locations: at(from, join(outside, 'a.txt')) })).toBe(true);
  });

  it('asks when the call does not say what it changes, or its diff says otherwise', async () => {
    expect(await asks({ kind: 'edit' })).toBe(true);
    expect(await asks({ kind: 'edit', locations: at('a.txt') })).toBe(true);
    expect(await asks({ kind: 'delete', locations: at(folder) })).toBe(true);
    const content = [{ type: 'diff' as const, path: join(outside, 'b.txt'), newText: 'x' }];
    const locations = at(join(folder, 'a.txt'));
    expect(await asks({ kind: 'edit', locations, content })).toBe(true);
  });

  it('asks about anything but an edit, and in default mode about every edit', async () => {
    const locations = at(join(folder, 'a.txt'));
    expect(await asks({ kind: 'execute', locations })).toBe(true);
    expect(await asks({ kind: 'edit', locations }, folder, 'default')).toBe(true);
  });
});

describe('an ACP agent the person allows a tool for the session', () => {
  const ONCE = { optionId: 'yes', kind: 'allow_once', name: 'Allow' } as const;
  const ALWAYS = { optionId: 'always', kind: 'allow_always', name: 'Always' } as const;
  const NO = { optionId: 'no', kind: 'reject_once', name: 'Reject' } as const;

  function agent(options: RequestPermissionRequest['options']) {
    const allowed = new Set<string>();
    const asked: string[] = [];
    const lines: (string | undefined)[] = [];
    const call = async (title: string, kind: Call['kind'], mode: AcpPermissionMode = 'default') => {
      const { outcome } = await answerPermission({
        req: { sessionId: 's', toolCall: { toolCallId: 't', title, kind }, options },
        label: 'Agent',
        mode,
        cwd: tmpdir(),
        translator: undefined,
        push: (envelopes) => lines.push(...envelopes.map((e) => e.content)),
        ask: async ({ tool }) => {
          asked.push(tool);
          return { approve: true, sessionAllow: true };
        },
        open: new Set(),
        allowed,
      });
      return outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome;
    };
    return { call, asked, lines };
  }

  it('is asked about that tool once and every other, and is only ever allowed the one call', async () => {
    const { call, asked } = agent([ALWAYS, ONCE, NO]);
    expect(await call('Edit', 'edit')).toBe('yes');
    expect(await call('Edit', 'edit')).toBe('yes');
    expect(asked).toEqual(['Agent: Edit']);
    expect(await call('Shell', 'execute')).toBe('yes');
    // The agent words the name, so the same one on another kind of call is another tool.
    expect(await call('Edit', 'execute')).toBe('yes');
    expect(asked).toEqual(['Agent: Edit', 'Agent: Shell', 'Agent: Edit']);
  });

  it.each(['default', 'bypassPermissions'] as const)(
    'is refused and the chat told why when it can only be allowed for good: %s',
    async (mode) => {
      const { call, asked, lines } = agent([ALWAYS, NO]);
      expect(await call('Edit', 'edit', mode)).toBe('no');
      expect(asked).toEqual([]);
      expect(lines).toEqual([
        'Agent was refused "Edit": it offers no way to allow one call without allowing more.',
      ]);
    },
  );
});
