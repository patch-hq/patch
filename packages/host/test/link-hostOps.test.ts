import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  HostOpError,
  LINK_FOLDER_POLICY,
  LOCAL_FOLDER_POLICY,
  createHostOps,
} from '../src/link/hostOps.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'hostops-'));
  const roots: string[] = [];
  const folderRegistry = {
    register: (p: string) => void roots.push(p),
    unregister: (p: string) => {
      const i = roots.indexOf(p);
      if (i >= 0) roots.splice(i, 1);
      return i >= 0;
    },
    roots: () => roots,
    snapshot: () => ({ roots: [...roots], recent: [] }),
  };
  const update = vi.fn();
  const ops = createHostOps({
    hostId: 'h1',
    folderRegistry: folderRegistry as never,
    hostStateStore: { update },
    claudeHome: dir,
    claudeProjectsRoot: join(dir, 'projects'),
    claudeSettingsSnapshot: () => ({ settingsJson: '{}', memories: [] }),
    logger: { info: () => undefined },
  });
  const sent: WireEvent[] = [];
  return { dir, ops, update, roots, announce: (e: WireEvent) => void sent.push(e), sent };
}

describe('hostOps folders', () => {
  it('the link policy insists on a directory, persists, and announces', () => {
    const { dir, ops, update, roots, announce, sent } = setup();
    ops.folders.add(dir, announce, LINK_FOLDER_POLICY);
    expect(roots).toEqual([dir]);
    expect(update).toHaveBeenCalledWith({ folderRoots: [dir] });
    expect(sent[0]).toMatchObject({ type: 'folders.updated', hostId: 'h1' });
  });

  it('refuses a path that is not a directory, changing nothing', () => {
    const { dir, ops, update, roots, announce, sent } = setup();
    const file = join(dir, 'file');
    writeFileSync(file, 'x');
    expect(() => ops.folders.add(file, announce, LINK_FOLDER_POLICY)).toThrow(HostOpError);
    expect(roots).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('the local policy registers and announces without checking or persisting', () => {
    const { ops, update, roots, announce, sent } = setup();
    ops.folders.add('/not/a/real/dir', announce, LOCAL_FOLDER_POLICY);
    expect(roots).toEqual(['/not/a/real/dir']);
    expect(update).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it('removing an unknown root reports false and announces nothing', () => {
    const { ops, announce, sent } = setup();
    expect(ops.folders.remove('/nope', announce, LINK_FOLDER_POLICY)).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('hostOps claude settings', () => {
  it('announces the new snapshot to whoever asked', () => {
    const { ops, announce, sent } = setup();
    ops.claude.setSettings('{"a":1}', announce);
    expect(sent[0]).toMatchObject({ type: 'claude_settings.updated', hostId: 'h1' });
  });
});
