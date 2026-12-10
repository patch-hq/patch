import { describe, expect, it } from 'vitest';
import { migrateV2 } from '../layout/migrate.js';
import { decodeLayout, encodeLayout } from '../layout/persist.js';
import { LayoutCorruptError } from '../layout/read.js';
import { focusedGroup } from '../model/select.js';
import { current } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import type { Layout, Node, Ref } from '../model/types.js';
import multi from './fixtures/layout-v2-multi.json';
import single from './fixtures/layout-v2-single.json';
import splits from './fixtures/layout-v2-split.json';

// The fixtures are payloads written by the v2 layout store (`patch.layout.v2`).

const clone = <T>(v: T): T => structuredClone(v);
const refsOf = (l: Layout): Ref[] => groupsOf(l.root).flatMap((g) => g.tabs.map(current));

type V2Pane = {
  type: string;
  id: string;
  tabs?: { descriptor: unknown }[];
  children?: { pane: V2Pane }[];
};
const liveTabCount = (p: { groups: { root: unknown }[] }): number => {
  const count = (n: V2Pane): number =>
    n.type === 'leaf' ? n.tabs!.length : n.children!.reduce((s, c) => s + count(c.pane), 0);
  return p.groups.reduce((s, g) => s + count(g.root as V2Pane), 0);
};

describe('a single group', () => {
  const out = migrateV2(clone(single));

  it('keeps the tabs in order, each with one history entry and a fresh id', () => {
    const g = groupsOf(out.root)[0]!;
    expect(g.tabs.map(current)).toEqual([
      { kind: 'chat', chatId: 'c1' },
      { kind: 'file', chatId: 'c1', path: '/repo/src/a.ts' },
    ]);
    expect(g.tabs.every((t) => t.at === 0 && t.entries.length === 1)).toBe(true);
    expect(g.tabs.map((t) => t.id)).not.toContain(single.groups[0]!.root.tabs![0]!.id);
  });

  it('keeps the active tab and the focus', () => {
    const g = focusedGroup(out);
    expect(g.id).toBe(single.groups[0]!.root.id);
    expect(current(g.tabs.find((t) => t.id === g.activeId)!)).toMatchObject({ kind: 'file' });
  });
});

describe('a group with splits, an artifact and a pending seq', () => {
  const payload = clone(splits);
  const out = migrateV2(payload);
  const rows = (n: Node): string[] =>
    n.type === 'split' ? [n.dir, ...n.children.flatMap((c) => rows(c.node))] : [];

  it('maps pane leaves to groups and pane splits to splits, joining v2 groups in a row', () => {
    expect(rows(out.root)).toEqual(['row', 'column', 'row']);
    expect(groupsOf(out.root)).toHaveLength(4);
  });

  it('keeps leaf ids and every live tab', () => {
    expect(groupsOf(out.root).map((g) => g.id)).toContain('pane-1796918744337-cuvmf');
    expect(refsOf(out)).toHaveLength(liveTabCount(payload));
  });

  it('drops the artifact url', () => {
    expect(refsOf(out)).toContainEqual({ kind: 'artifact', chatId: 'c1', artifactId: 'art1' });
    expect(JSON.stringify(out)).not.toContain('sig=');
  });

  it('does not carry v2’s transient pending seq (v2 itself ignored it on load)', () => {
    expect(
      groupsOf(out.root)
        .flatMap((g) => g.tabs)
        .some((t) => t.pendingSeq !== undefined),
    ).toBe(false);
  });

  it('keeps the size of each v2 group', () => {
    const top = out.root as Extract<Node, { type: 'split' }>;
    expect(top.children.map((c) => c.size)).toEqual([0.5, 0.5]);
  });

  it('focuses the focused group’s active pane', () => {
    expect(out.focusedGroupId).toBe('pane-1796918744337-c9iwk');
  });

  it('survives a v3 save and load unchanged', () => {
    expect(decodeLayout(JSON.parse(encodeLayout(out)))).toEqual(out);
  });
});

describe('several groups with stashed per-chat layouts', () => {
  const payload = clone(multi);
  const out = migrateV2(payload);

  it('carries the live trees only', () => {
    expect(Object.keys(payload.groups[0]!.layouts)).toEqual(['c1']);
    expect(refsOf(out)).toHaveLength(liveTabCount(payload));
    expect(refsOf(out)).not.toContainEqual({ kind: 'terminal', chatId: 'c1' });
  });

  it('maps every page kind', () => {
    expect(new Set(refsOf(out).map((r) => r.kind))).toEqual(
      new Set([
        'chat',
        'files',
        'settings',
        'job',
        'hostFiles',
        'pad',
        'newPad',
        'jobs',
        'pads',
        'triage',
        'inbox',
      ]),
    );
    expect(refsOf(out)).toContainEqual({ kind: 'job', jobId: 'new' });
    expect(refsOf(out)).toContainEqual({ kind: 'hostFiles' });
    expect(refsOf(out)).toContainEqual({ kind: 'newPad', chatId: 'c3' });
    expect(refsOf(out)).toContainEqual({ kind: 'settings' });
  });

  it('sizes the groups by their v2 sizes', () => {
    const top = out.root as Extract<Node, { type: 'split' }>;
    expect(top.children).toHaveLength(3);
    expect(top.children.reduce((n, c) => n + c.size, 0)).toBeCloseTo(1);
  });

  it('a stale active tab or pane id resolves as v2 itself did', () => {
    const p = clone(multi);
    p.groups[0]!.root.activeTabId = 'gone';
    p.groups[0]!.activePaneId = 'gone';
    p.focusedGroupId = p.groups[0]!.id;
    const l = migrateV2(p);
    expect(focusedGroup(l).id).toBe(p.groups[0]!.root.id);
    expect(current(focusedGroup(l).tabs.find((t) => t.id === focusedGroup(l).activeId)!)).toEqual({
      kind: 'chat',
      chatId: 'c4',
    });
  });
});

describe('loud on anything it cannot read', () => {
  const badDescriptor = (descriptor: unknown): (() => Layout) => {
    const p = clone(splits);
    (
      p.groups[0]!.root as unknown as { children: { pane: V2Pane }[] }
    ).children[0]!.pane.tabs![0]!.descriptor = descriptor;
    return () => migrateV2(p);
  };

  it('throws on an unknown tab kind, naming it and where', () => {
    const run = badDescriptor({ kind: 'page', page: 'hologram' });
    expect(run).toThrow(LayoutCorruptError);
    expect(run).toThrow(/hologram/);
    try {
      run();
    } catch (e) {
      const err = e as LayoutCorruptError;
      expect(err.path).toBe('$.groups[0].root.children[0].pane.tabs[0].descriptor');
      expect(err.value).toEqual({ kind: 'page', page: 'hologram' });
    }
  });

  it('throws on a v3 kind used as a v2 kind', () => {
    expect(badDescriptor({ kind: 'jobs' })).toThrow(/unknown tab kind "jobs"/);
  });

  it('throws on a tab missing a required field', () => {
    expect(badDescriptor({ kind: 'file', chatId: 'c1' })).toThrow(/not a valid file tab/);
  });

  it.each([
    ['a non-object', 42, /expected an object/],
    ['no groups array', {}, /expected an array/],
    ['an empty groups array', { groups: [], focusedGroupId: 'x' }, /no groups/],
  ])('throws on %s', (_, raw, why) => {
    expect(() => migrateV2(raw)).toThrow(why);
  });

  it('throws when the focused group does not exist', () => {
    const p = clone(single);
    p.focusedGroupId = 'nope';
    expect(() => migrateV2(p)).toThrow(/names no group/);
  });
});
