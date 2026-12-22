// Agent change tracking (spec/02 § Agent changes).

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino, { type Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { AGENT_CHANGES_MAX, AgentChanges } from '../../src/hostFiles/agentChanges.js';

let dir: string;
let statePath: string;
let events: WireEvent[];
let clock: number;
const error = vi.fn();

function make(): AgentChanges {
  return new AgentChanges({
    hostId: 'h1',
    statePath,
    folderOf: (chatId) => (chatId === 'c1' ? '/work/proj' : undefined),
    emit: (e) => events.push(e),
    now: () => ++clock,
    logger: { ...pino({ level: 'silent' }), error } as unknown as Logger,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-agent-changes-'));
  statePath = join(dir, 'agent-changes.json');
  events = [];
  clock = 0;
  error.mockClear();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('AgentChanges', () => {
  it('says when a file-writing tool call starts and when it finishes', () => {
    const c = make();
    c.toolStarted('c1', 'Edit', 'k1', { file_path: '/work/proj/a.ts' });
    c.toolFinished('c1', 'k1');
    expect(events).toEqual([
      {
        type: 'patch.host_file_activity',
        hostId: 'h1',
        path: '/work/proj/a.ts',
        chatId: 'c1',
        state: 'editing',
        at: 1,
      },
      {
        type: 'patch.host_file_activity',
        hostId: 'h1',
        path: '/work/proj/a.ts',
        chatId: 'c1',
        state: 'done',
        at: 2,
      },
    ]);
    expect(c.list()).toEqual([{ path: '/work/proj/a.ts', chatId: 'c1', state: 'done', at: 2 }]);
  });

  it('follows Write and NotebookEdit, and resolves a relative path against the chat folder', () => {
    const c = make();
    c.toolStarted('c1', 'Write', 'k1', { file_path: 'notes/n.md' });
    c.toolStarted('c1', 'NotebookEdit', 'k2', { notebook_path: '/work/proj/nb.ipynb' });
    expect(c.list().map((x) => x.path)).toEqual(['/work/proj/nb.ipynb', '/work/proj/notes/n.md']);
  });

  it('ignores every other tool, and a call it never saw start', () => {
    const c = make();
    c.toolStarted('c1', 'Read', 'k1', { file_path: '/work/proj/a.ts' });
    c.toolStarted('c1', 'Edit', 'k2', {});
    c.toolStarted('c2', 'Edit', 'k3', { file_path: 'relative-to-nothing' });
    c.toolFinished('c1', 'k1');
    expect(events).toEqual([]);
    expect(c.list()).toEqual([]);
  });

  it('keeps one entry per path, newest first, and at most the limit', () => {
    const c = make();
    c.toolStarted('c1', 'Edit', 'k1', { file_path: '/a' });
    c.toolStarted('c1', 'Edit', 'k2', { file_path: '/b' });
    c.toolStarted('c1', 'Edit', 'k3', { file_path: '/a' });
    expect(c.list().map((x) => x.path)).toEqual(['/a', '/b']);
    for (let i = 0; i < AGENT_CHANGES_MAX + 20; i++) {
      c.toolStarted('c1', 'Edit', `n${i}`, { file_path: `/f${i}` });
    }
    expect(c.list()).toHaveLength(AGENT_CHANGES_MAX);
  });

  it('keeps finished changes across a restart, but not an edit still in progress', () => {
    const c = make();
    c.toolStarted('c1', 'Edit', 'k1', { file_path: '/a' });
    c.toolFinished('c1', 'k1');
    c.toolStarted('c1', 'Edit', 'k2', { file_path: '/b' });
    expect(
      make()
        .list()
        .map((x) => [x.path, x.state]),
    ).toEqual([['/a', 'done']]);
  });

  it('starts empty when there is no file, without complaint', () => {
    expect(make().list()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it('starts empty, loudly, when the file is corrupt or has the wrong shape', () => {
    for (const bad of ['{not json', '{"a":1}', '[{"path":1}]']) {
      error.mockClear();
      writeFileSync(statePath, bad);
      expect(make().list(), bad).toEqual([]);
      expect(error, bad).toHaveBeenCalledTimes(1);
    }
  });

  it('writes the list atomically, leaving no temp file', () => {
    const c = make();
    c.toolStarted('c1', 'Edit', 'k1', { file_path: '/a' });
    c.toolFinished('c1', 'k1');
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toHaveLength(1);
    expect(() => readFileSync(`${statePath}.patch-tmp`)).toThrow();
  });

  it('logs and carries on when the list cannot be saved', () => {
    statePath = join(dir, 'missing-parent', 'x', 'agent-changes.json');
    writeFileSync(join(dir, 'missing-parent'), 'a file where a folder should be');
    const c = make();
    error.mockClear();
    c.toolStarted('c1', 'Edit', 'k1', { file_path: '/a' });
    expect(() => c.toolFinished('c1', 'k1')).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
    expect(c.list()).toHaveLength(1);
  });
});

describe('AgentChanges.runEnded', () => {
  it('closes the calls a run never got a result for, for that chat only', () => {
    const c = make();
    c.toolStarted('c1', 'Edit', 'k1', { file_path: '/work/proj/a.ts' });
    c.toolStarted('c1', 'Write', 'k2', { file_path: '/work/proj/b.ts' });
    c.toolStarted('c2', 'Edit', 'k3', { file_path: '/other/c.ts' });
    events.length = 0;
    c.runEnded('c1');
    expect(events.map((e) => e.type === 'patch.host_file_activity' && [e.path, e.state])).toEqual([
      ['/work/proj/a.ts', 'done'],
      ['/work/proj/b.ts', 'done'],
    ]);
    c.toolFinished('c2', 'k3');
    expect(c.list().find((x) => x.path === '/other/c.ts')?.state).toBe('done');
    events.length = 0;
    c.runEnded('c1');
    expect(events).toEqual([]);
  });
});
