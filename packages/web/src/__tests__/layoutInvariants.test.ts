import { describe, expect, it } from 'vitest';
import {
  closeGroup,
  closeOthers,
  closeTabs,
  closeWhere,
  moveTab,
  moveToNewGroup,
} from '../model/close.js';
import { reopen } from '../model/closed.js';
import { shownTabs } from '../model/splits.js';
import { canGo } from '../model/history.js';
import { commit, go } from '../model/commit.js';
import { violation } from '../model/invariants.js';
import { place, type Intent } from '../model/place.js';
import { tabsOf } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Layout, Ref } from '../model/types.js';
import { emptyLayout, remap } from '../model/workspace.js';

/** Small deterministic generator, so a failure names its seed. */
function rng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
}

const REFS: Ref[] = [
  ...['a', 'b', 'c', 'd'].flatMap((id): Ref[] => [
    { kind: 'chat', chatId: id },
    { kind: 'view', chatId: id, viewId: '/x' },
    { kind: 'view', chatId: id, viewId: '/y' },
    { kind: 'terminal', chatId: id },
  ]),
  { kind: 'file', hostId: 'h', path: '/1' },
  { kind: 'file', hostId: 'h', path: '/2' },
  { kind: 'file', hostId: 'h', path: '/3' },
  { kind: 'jobs' },
  { kind: 'job', jobId: 'j1' },
  { kind: 'job', jobId: 'j2' },
  { kind: 'pads' },
  { kind: 'artifacts' },
  { kind: 'template', templateId: 't1' },
  { kind: 'newChat', draft: 'd1' },
  { kind: 'newChat', draft: 'd2' },
];

function step(l: Layout, r: () => number): Layout {
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const ref = pick(REFS);
  const groups = groupsOf(l.root);
  const tab = pick(
    tabsOf(l).filter((t) =>
      groupsOf(l.root).some((g) => l.workspaces[g.workspaceId]!.tabs.includes(t)),
    ),
  );
  const pane = pick(groups.flatMap((g) => shownTabs(l.workspaces[g.workspaceId]!))).id;
  const edge = pick(['left', 'right', 'top', 'bottom'] as const);
  const intents: Intent[] = [
    'open',
    'open',
    'open',
    'add',
    'group',
    'beside',
    { type: 'drop-tab', groupId: pick(groups).id, index: Math.floor(r() * 4) },
    { type: 'split', tabId: pane, edge },
    { type: 'split', tabId: pane, edge },
  ];
  switch (Math.floor(r() * 12)) {
    case 0:
      return closeTabs(l, [tab.id]);
    case 1:
      return closeGroup(l, pick(groups).id);
    case 2:
      return closeOthers(l, tab.id);
    case 3:
      return closeWhere(l, (x) => 'chatId' in x && x.chatId === ref['chatId' as never]);
    case 4: {
      const home = Object.values(l.workspaces).find((w) => w.tabs[0]!.id === tab.id);
      if (home) return l;
      const how = r();
      if (how < 0.2) return moveToNewGroup(l, tab.id);
      return how < 0.6
        ? moveTab(l, tab.id, { tabId: pane, edge })
        : moveTab(l, tab.id, { groupId: pick(groups).id, index: Math.floor(r() * 4) });
    }
    case 5: {
      const delta = r() < 0.5 ? -1 : 1;
      return canGo(l.history, delta) ? go(l, delta) : l;
    }
    case 6: {
      const from = pick(['/1', '/2', '/3']);
      const to = pick(['/1', '/2', '/3']);
      const on = (x: Ref, path: string): boolean => x.kind === 'file' && x.path === path;
      if (from === to) return l;
      return remap(
        closeWhere(l, (x) => on(x, to)),
        (x) => (on(x, from) ? ({ ...x, path: to } as Ref) : x),
      );
    }
    case 7:
      return reopen(l);
    default:
      return place(l, ref, pick(intents), r() < 0.2 ? 3 : undefined);
  }
}

describe('any sequence of actions', () => {
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))(
    'keeps the layout invariants (seed %i)',
    (seed) => {
      const r = rng(seed);
      let l = emptyLayout();
      for (let i = 0; i < 150; i++) {
        const next = step(l, r);
        l = commit(next, true);
        expect(violation(l), `seed ${seed} step ${i}`).toBeUndefined();
      }
    },
  );
});
